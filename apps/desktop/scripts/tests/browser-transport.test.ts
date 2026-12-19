/**
 * Browser transports (roadmap A4): the routing layer (browser/transport.ts), the app browser's
 * window-open rule (browser/transport-owned.ts) and the session fetch (portal/course/portal-fetch-session.ts),
 * with injected fakes — no window, no network, no AppleScript.
 *
 *  - An 'app' tab never reaches AppleScript and a student-browser tab never reaches the app browser,
 *    for every one of the thirteen operations.
 *  - Calls that name no tab follow the setting; the mock browser and an offline eval run keep going
 *    to the AppleScript module as before.
 *  - In eval mode neither transport drives anything (the app browser's host is never touched).
 *  - The window-open rule allows http(s) and an empty start, refuses every other scheme.
 *  - The session fetch only ever sends one GET shape, refuses other schemes and other sites, keeps
 *    the size guard, the stop signal and the time-out, and returns the tab version's result shapes.
 */
import { issueTicket } from '../../electron/services/autofill/portal/safety/action-gate'
import assert from 'node:assert/strict'
import {
  getActiveBrowserTransport,
  setActiveBrowserTransport,
  setTransportBackendsForTest,
  TRANSPORT_OPERATIONS,
  untargetedTransportName,
  type BrowserTransportBackend
} from '../../electron/services/autofill/browser/transport'
import * as routed from '../../electron/services/autofill/browser/transport'
import { localTestbedAddress } from '../../electron/services/autofill/bench/local-testbed'
import {
  decideWindowOpen,
  isLoadableAddress,
  scriptResultText,
  setOwnedBrowserHost,
  type OwnedBrowserHost
} from '../../electron/services/autofill/browser/transport-owned'
import * as owned from '../../electron/services/autofill/browser/transport-owned'
import type { BrowserTabTarget } from '../../electron/services/autofill/browser/types'
import {
  createSessionPortalFetch,
  type SessionFetcher,
  type SessionGetInit
} from '../../electron/services/autofill/portal/course/portal-fetch-session'
import type { TestSuite } from './suites'

const APP_TAB: BrowserTabTarget = { appName: 'AutoFill Desk', engine: 'app', windowId: '7', tabId: '21', url: 'http://127.0.0.1:1/a', title: 'A' }
const CHROME_TAB: BrowserTabTarget = { appName: 'Google Chrome', engine: 'chromium', windowId: '1', tabId: '2', url: 'http://127.0.0.1:1/b', title: 'B' }
const SAFARI_TAB: BrowserTabTarget = { appName: 'Safari', engine: 'safari', windowId: '1', tabId: '1', url: 'http://127.0.0.1:1/c', title: 'C' }

function recorder(name: string, log: string[]): BrowserTransportBackend {
  const b: Record<string, unknown> = {}
  for (const op of TRANSPORT_OPERATIONS) {
    b[op] = (..._args: unknown[]) => {
      log.push(`${name}.${op}`)
      if (op === 'classifyAppleScriptError') return { ok: false, reason: 'error', browserName: name, message: '' }
      return Promise.resolve(null)
    }
  }
  return b as unknown as BrowserTransportBackend
}

/** Calls one routed operation with a target (or the browser) of the given tab. */
async function callWith(op: (typeof TRANSPORT_OPERATIONS)[number], t: BrowserTabTarget): Promise<void> {
  const signal = new AbortController().signal
  switch (op) {
    case 'detectActiveBrowserTab':
      await routed.detectActiveBrowserTab()
      return
    case 'executeInLockedTab':
      await routed.executeInLockedTab(t, '1')
      return
    case 'countUnsavedAppWork':
      await routed.countUnsavedAppWork(t)
      return
    case 'classifyAppleScriptError':
      routed.classifyAppleScriptError(new Error('x'), t.appName)
      return
    case 'captureExternalPortalScout':
      await routed.captureExternalPortalScout(t)
      return
    case 'navigateBrowserTabAndWait':
      await routed.navigateBrowserTabAndWait(t, 'http://127.0.0.1:1/next', signal)
      return
    case 'captureBrowserUniversalActionMap':
      await routed.captureBrowserUniversalActionMap(t)
      return
    case 'listBrowserWindowTabs':
      await routed.listBrowserWindowTabs(t.appName, t.engine, t.windowId)
      return
    case 'findMatchingOpenBrowserTab':
      await routed.findMatchingOpenBrowserTab(t, { workLabel: 'x' })
      return
    case 'clickAndFollowNewTab':
      await routed.clickAndFollowNewTab(t, 'E1', signal, issueTicket('click', 'fill-and-review', 'E1'))
      return
    case 'bringBrowserTabToFront':
      await routed.bringBrowserTabToFront(t)
      return
    case 'closeBrowserTab':
      await routed.closeBrowserTab(t)
      return
    case 'openNewBrowserTab':
      await routed.openNewBrowserTab(t, 'http://127.0.0.1:1/new', signal)
      return
  }
}

function withEnv<T>(patch: Record<string, string | undefined>, fn: () => Promise<T>): Promise<T> {
  const saved: Record<string, string | undefined> = {}
  for (const k of Object.keys(patch)) {
    saved[k] = process.env[k]
    if (patch[k] === undefined) delete process.env[k]
    else process.env[k] = patch[k]
  }
  return fn().finally(() => {
    for (const k of Object.keys(saved)) {
      if (saved[k] === undefined) delete process.env[k]
      else process.env[k] = saved[k]
    }
  })
}

async function routingCases(): Promise<void> {
  assert.equal(TRANSPORT_OPERATIONS.length, 13, 'thirteen operations')
  for (const op of TRANSPORT_OPERATIONS) {
    assert.equal(typeof (routed as unknown as Record<string, unknown>)[op], 'function', `routing exports ${op}`)
    assert.equal(typeof (owned as unknown as Record<string, unknown>)[op], 'function', `app browser implements ${op}`)
  }
  const log: string[] = []
  setTransportBackendsForTest({ applescript: recorder('applescript', log), owned: recorder('owned', log) })
  const before = getActiveBrowserTransport()
  try {
    await withEnv({ MOCK_BROWSER: undefined, AUTOFILL_EVAL: undefined }, async () => {
      for (const setting of ['student-browser', 'app-browser'] as const) {
        setActiveBrowserTransport(setting)
        for (const op of TRANSPORT_OPERATIONS) {
          if (op === 'detectActiveBrowserTab') continue
          for (const [tab, want] of [
            [APP_TAB, 'owned'],
            [CHROME_TAB, 'applescript'],
            [SAFARI_TAB, 'applescript']
          ] as const) {
            log.length = 0
            await callWith(op, tab)
            assert.deepEqual(log, [`${want}.${op}`], `${op} on a ${tab.engine} tab (setting ${setting}) goes to ${want} only`)
          }
        }
      }

      // Calls that name no tab follow the setting
      setActiveBrowserTransport('student-browser')
      log.length = 0
      await routed.detectActiveBrowserTab()
      await routed.captureExternalPortalScout()
      assert.deepEqual(log, ['applescript.detectActiveBrowserTab', 'applescript.captureExternalPortalScout'])
      setActiveBrowserTransport('app-browser')
      log.length = 0
      await routed.detectActiveBrowserTab()
      await routed.captureExternalPortalScout(null)
      assert.deepEqual(log, ['owned.detectActiveBrowserTab', 'owned.captureExternalPortalScout'])
      assert.equal(untargetedTransportName(), 'owned')

      // A browser named, not a tab: it goes to the browser named, whatever the setting
      log.length = 0
      await routed.listBrowserWindowTabs('Google Chrome', 'chromium')
      routed.classifyAppleScriptError(new Error('x'), 'Google Chrome')
      assert.deepEqual(log, ['applescript.listBrowserWindowTabs', 'applescript.classifyAppleScriptError'])
      setActiveBrowserTransport('student-browser')
      log.length = 0
      await routed.listBrowserWindowTabs('AutoFill Desk', 'app')
      assert.deepEqual(log, ['owned.listBrowserWindowTabs'])

      // An unknown value falls back to the default
      setActiveBrowserTransport('something-else' as never)
      assert.equal(getActiveBrowserTransport(), 'student-browser')
    })

    // The mock browser and offline eval runs keep the AppleScript module for target-less calls
    setActiveBrowserTransport('app-browser')
    for (const env of [
      { MOCK_BROWSER: '1', AUTOFILL_EVAL: undefined },
      { MOCK_BROWSER: undefined, AUTOFILL_EVAL: '1' }
    ]) {
      await withEnv(env, async () => {
        log.length = 0
        await routed.detectActiveBrowserTab()
        await routed.captureExternalPortalScout()
        assert.deepEqual(log, ['applescript.detectActiveBrowserTab', 'applescript.captureExternalPortalScout'], JSON.stringify(env))
        assert.equal(untargetedTransportName(), 'applescript')
        // ...and an 'app' tab still never reaches AppleScript
        log.length = 0
        await routed.executeInLockedTab(APP_TAB, '1')
        assert.deepEqual(log, ['owned.executeInLockedTab'])
      })
    }
  } finally {
    setTransportBackendsForTest(null)
    setActiveBrowserTransport(before)
  }
}

/** Eval mode with the REAL backends: neither drives anything; the app browser's host is never touched. */
async function evalModeCases(): Promise<void> {
  let hostCalls = 0
  const touch = (): never => {
    hostCalls++
    throw new Error('host touched')
  }
  const fakeHost: OwnedBrowserHost = {
    portalSession: touch,
    createWindow: touch,
    onBeforeQuit: touch,
    quit: touch,
    downloadsDir: touch
  }
  setOwnedBrowserHost(fakeHost)
  const before = getActiveBrowserTransport()
  try {
    await withEnv({ AUTOFILL_EVAL: '1', MOCK_BROWSER: undefined }, async () => {
      const signal = new AbortController().signal
      await assert.rejects(routed.executeInLockedTab(APP_TAB, '1'), /offline eval/, 'app tab: refused in eval mode')
      await assert.rejects(routed.executeInLockedTab(CHROME_TAB, '1'), /offline eval/, 'student tab: AppleScript refused in eval mode')
      assert.equal(await routed.navigateBrowserTabAndWait(APP_TAB, 'http://127.0.0.1:1/x', signal), null)
      assert.equal(await routed.openNewBrowserTab(APP_TAB, 'http://127.0.0.1:1/x', signal), null)
      assert.deepEqual(await routed.listBrowserWindowTabs('AutoFill Desk', 'app'), [])
      assert.equal((await routed.clickAndFollowNewTab(APP_TAB, 'E1', signal, issueTicket('click', 'fill-and-review', 'E1'))).ok, false)
      assert.equal(await routed.bringBrowserTabToFront(APP_TAB), 'unknown')
      await routed.closeBrowserTab(APP_TAB)
      assert.equal(await routed.countUnsavedAppWork(APP_TAB), 0)
      setActiveBrowserTransport('app-browser')
      assert.equal(await routed.detectActiveBrowserTab(), null)
      assert.equal(routed.openPortalSignInWindow('https://portal.invalid/'), null)
      const r = await createSessionPortalFetch().get('https://portal.invalid/x', signal)
      assert.equal(r.ok, false)
      assert.match(String(r.error), /offline eval/)
    })
    assert.equal(hostCalls, 0, 'the app browser host was never touched in eval mode')
  } finally {
    setOwnedBrowserHost(null)
    setActiveBrowserTransport(before)
  }
}

function windowOpenRuleCases(): void {
  for (const ok of ['', '   ', 'about:blank', 'ABOUT:BLANK', 'http://127.0.0.1:9/x', 'https://tool.invalid/launch?x=1', 'HTTPS://tool.invalid/']) {
    assert.equal(decideWindowOpen(ok), 'allow', `allowed: "${ok}"`)
  }
  for (const no of [
    'javascript:alert(1)',
    'file:///etc/hosts',
    'data:text/html,<p>x</p>',
    'blob:https://tool.invalid/0f0f',
    'mailto:someone@tool.invalid',
    'chrome://settings',
    'about:srcdoc',
    'about:blank#x',
    'ftp://tool.invalid/f',
    'custom-app://open',
    'not an address'
  ]) {
    assert.equal(decideWindowOpen(no), 'deny', `refused: "${no}"`)
  }
  assert.equal(isLoadableAddress('https://x.invalid/'), true)
  assert.equal(isLoadableAddress('about:blank'), false)
  assert.equal(isLoadableAddress('javascript:1'), false)

  // Test bed: one local address may be loaded through the dev harness, only on an isolated data
  // folder and only plain http on this machine (bench/local-testbed.ts)
  const bed = '/tmp/af-testbed-data'
  assert.equal(localTestbedAddress('http://localhost:3000/login/session_token?token=x', bed), 'http://localhost:3000/login/session_token?token=x')
  assert.equal(localTestbedAddress('http://127.0.0.1:3000/', bed), 'http://127.0.0.1:3000/')
  assert.equal(localTestbedAddress('http://localhost:3000/', undefined), null, 'the student\'s own data folder')
  assert.equal(localTestbedAddress('http://localhost:3000/', '  '), null)
  assert.equal(localTestbedAddress('https://school.invalid/', bed), null, 'a real site')
  assert.equal(localTestbedAddress('http://school.invalid/', bed), null)
  assert.equal(localTestbedAddress('http://localhost.school.invalid/', bed), null)
  assert.equal(localTestbedAddress('http://user:pw@localhost:3000/', bed), null)
  assert.equal(localTestbedAddress('file:///etc/hosts', bed), null)
  assert.equal(localTestbedAddress(undefined, bed), null)
  assert.equal(scriptResultText('  text \n'), 'text', 'trimmed, as AppleScript output')
  assert.equal(scriptResultText(undefined), '')
  assert.equal(scriptResultText(null), '')
  assert.equal(scriptResultText(3), '3')
  assert.equal(scriptResultText(true), 'true')
  assert.equal(scriptResultText({ a: 1 }), '{"a":1}')
}

function bodyOf(n: number): Buffer {
  const b = Buffer.alloc(n)
  for (let i = 0; i < n; i++) b[i] = (i * 31 + (i >> 8)) & 0xff
  return b
}

async function sessionFetchCases(): Promise<void> {
  const calls: Array<{ url: string; init: SessionGetInit }> = []
  const big = bodyOf(200_003)
  const respond = (url: string): Response => {
    const u = new URL(url)
    let res: Response
    if (u.pathname === '/api/list') {
      res = new Response(JSON.stringify({ Modules: [{ Title: 'Unit 1 — “quoted” ✓' }] }), { status: 200, headers: { 'content-type': 'application/json; charset=UTF-8' } })
    } else if (u.pathname === '/files/big.bin') {
      res = new Response(new Uint8Array(big), { status: 200, headers: { 'content-type': 'application/pdf' } })
    } else if (u.pathname === '/declared-huge') {
      res = new Response('x', { status: 200, headers: { 'content-type': 'application/pdf', 'content-length': String(500 * 1024 * 1024) } })
    } else if (u.pathname === '/redirected') {
      res = new Response('<p>moved</p>', { status: 200, headers: { 'content-type': 'text/html' } })
      Object.defineProperty(res, 'url', { value: 'https://portal.invalid/landed?token=secret' })
    } else {
      res = new Response('<html>Not found</html>', { status: 404, headers: { 'content-type': 'text/html' } })
    }
    return res
  }
  const fetcher: SessionFetcher = async (url, init) => {
    calls.push({ url, init })
    if (new URL(url).pathname === '/broken') throw new Error('net::ERR_CONNECTION_REFUSED')
    if (new URL(url).pathname === '/slow') {
      return await new Promise<Response>((resolve, reject) => {
        const t = setTimeout(() => resolve(new Response('late')), 2000)
        init.signal.addEventListener('abort', () => {
          clearTimeout(t)
          reject(new Error('aborted'))
        })
      })
    }
    return respond(url)
  }
  const live = new AbortController().signal
  const pf = createSessionPortalFetch({ fetch: fetcher, origin: 'https://portal.invalid' })
  assert.deepEqual(Object.keys(pf), ['get'], 'the only operation is get')

  // JSON, utf-8 intact; the reported address carries no query
  const list = await pf.get('https://portal.invalid/api/list?x=1', live)
  assert.equal(list.ok, true)
  assert.equal(list.status, 200)
  assert.equal(list.mime, 'application/json')
  assert.equal(JSON.parse(list.bytes!.toString('utf8')).Modules[0].Title, 'Unit 1 — “quoted” ✓')
  assert.equal(list.finalUrl, 'https://portal.invalid/api/list')

  // File bytes arrive whole
  const file = await pf.get('https://portal.invalid/files/big.bin', live)
  assert.equal(file.ok, true)
  assert.equal(file.mime, 'application/pdf')
  assert.ok(file.bytes && file.bytes.equals(big), 'bytes identical')

  // A redirect's final address, without its query
  const moved = await pf.get('https://portal.invalid/redirected', live)
  assert.equal(moved.finalUrl, 'https://portal.invalid/landed')

  // Not found: reported with its status (as the tab version)
  const nf = await pf.get('https://portal.invalid/missing', live)
  assert.equal(nf.ok, false)
  assert.equal(nf.status, 404)
  assert.equal(nf.mime, 'text/html')

  // GET only, one request shape, nothing else can be passed
  assert.ok(calls.length >= 4)
  for (const c of calls) {
    assert.deepEqual(Object.keys(c.init).sort(), ['credentials', 'method', 'redirect', 'signal'])
    assert.equal(c.init.method, 'GET')
    assert.equal(c.init.redirect, 'follow')
    assert.equal(c.init.credentials, 'include')
    assert.ok(Object.isFrozen(c.init), 'the request shape cannot be changed by the fetcher')
    assert.ok(!('body' in c.init) && !('headers' in c.init))
  }
  const sneaky = pf as unknown as { get: (url: string, signal: AbortSignal, init?: unknown) => Promise<unknown> }
  calls.length = 0
  await sneaky.get('https://portal.invalid/api/list', live, { method: 'POST', body: 'x', headers: { 'x-a': '1' } })
  assert.equal(calls[0].init.method, 'GET', 'an extra argument cannot change the method')
  assert.ok(!('body' in calls[0].init))

  // Other sites and other schemes are refused before any request
  calls.length = 0
  for (const [addr, err] of [
    ['https://elsewhere.invalid/api', 'other site'],
    ['http://portal.invalid/api', 'other site'],
    ['file:///etc/hosts', 'unsupported address'],
    ['javascript:alert(1)', 'unsupported address'],
    ['data:text/plain,hi', 'unsupported address'],
    ['not an address', 'unsupported address']
  ] as const) {
    const r = await pf.get(addr, live)
    assert.equal(r.ok, false, addr)
    assert.equal(r.status, 0)
    assert.equal(r.error, err, addr)
    assert.equal(r.bytes, null)
  }
  assert.equal(calls.length, 0, 'nothing was requested')

  // Without an origin any web address is fetched, still never another scheme
  const open = createSessionPortalFetch({ fetch: fetcher })
  assert.equal((await open.get('https://elsewhere.invalid/api/list', live)).ok, true)
  assert.equal((await open.get('file:///etc/hosts', live)).error, 'unsupported address')

  // Size guard: by declared length (body never read) and while reading
  const small = createSessionPortalFetch({ fetch: fetcher, maxBytes: 1000 })
  const declared = await small.get('https://portal.invalid/declared-huge', live)
  assert.equal(declared.ok, false)
  assert.equal(declared.error, 'too large')
  assert.equal(declared.mime, 'application/pdf')
  const streamed = await small.get('https://portal.invalid/files/big.bin', live)
  assert.equal(streamed.error, 'too large')
  assert.equal(streamed.bytes, null)

  // A failed request; a stop before and during; a time-out
  const broken = await open.get('https://portal.invalid/broken', live)
  assert.equal(broken.ok, false)
  assert.equal(broken.status, 0)
  assert.match(String(broken.error), /ERR_CONNECTION_REFUSED/)
  const stoppedBefore = new AbortController()
  stoppedBefore.abort()
  assert.equal((await open.get('https://portal.invalid/api/list', stoppedBefore.signal)).error, 'stopped')
  const stopMid = new AbortController()
  setTimeout(() => stopMid.abort(), 50)
  assert.equal((await open.get('https://portal.invalid/slow', stopMid.signal)).error, 'stopped')
  const quick = createSessionPortalFetch({ fetch: fetcher, timeoutMs: 80 })
  assert.equal((await quick.get('https://portal.invalid/slow', live)).error, 'timed out')

  // Logging carries addresses without their query
  const lines: string[] = []
  const logged = createSessionPortalFetch({ fetch: fetcher, maxBytes: 10, onLog: (_l, m) => lines.push(m) })
  await logged.get('https://portal.invalid/files/big.bin?token=secret', live)
  assert.ok(lines.length > 0 && lines.every((l) => !l.includes('secret') && !l.includes('?')), lines.join(' | '))
}

export const suite: TestSuite = {
  name: 'Browser transports (routing by tab, setting for untargeted calls, eval blocks both, window-open rule, GET-only session fetch)',
  run: async (ctx) => {
    ctx.step?.('routing')
    await routingCases()
    ctx.step?.('eval mode')
    await evalModeCases()
    ctx.step?.('window-open rule')
    windowOpenRuleCases()
    ctx.step?.('session fetch')
    await sessionFetchCases()
  }
}
