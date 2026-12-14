/**
 * The request hub (browser/request-hub.ts; decisions.md 2026-12-12 "A page is ready when its data
 * has arrived"): a page shell with plenty of stable text was read before the data request that fills
 * it had answered. The hub counts, per tab, the requests in flight that can change what the page
 * shows, from the session's own request events; the ready wait (transport-owned.ts
 * `waitForOwnedReady`) waits for the tab to be quiet, bounded.
 *
 * Bookkeeping with a fake clock: counted and uncounted; a redirect keeps one entry; completion,
 * error and a delegate's cancel remove; ignored resource types and requests with no tab; a long
 * request stops counting after `LONG_REQUEST_MS`; a tab forgotten on close and on a new main-frame
 * request. The binding with a fake session: one listener per event, installed with the first tab
 * (or the save watch's delegate), kept while the session has either, removed after; the delegate
 * decides every request as before and nothing is held when it is cleared. The real Electron session
 * and real pages are covered by the app-browser self-test (`npm run test:transport`). Zero network use.
 */
import assert from 'node:assert/strict'
import {
  countsForPage,
  LONG_REQUEST_MS,
  NETWORK_QUIET_MAX_MS,
  RequestHub,
  RequestLedger,
  type HubSession
} from '../../electron/services/autofill/browser/request-hub'
import { readingTabRefuses } from '../../electron/services/autofill/browser/reading-tabs'
import type { TestSuite } from './suites'

function clock(): { now: () => number; advance: (ms: number) => void } {
  let t = 1_000_000
  return { now: () => t, advance: (ms) => (t += ms) }
}

/** A request event; `null` = made by no tab (no webContentsId) */
const req = (id: number, resourceType: string, webContentsId: number | null = 7): { id: number; resourceType: string; webContentsId?: number } =>
  webContentsId === null ? { id, resourceType } : { id, resourceType, webContentsId }

function constantsCases(): void {
  assert.equal(LONG_REQUEST_MS, 4_000)
  assert.equal(NETWORK_QUIET_MAX_MS, 6_000)
  assert.ok(NETWORK_QUIET_MAX_MS > LONG_REQUEST_MS, 'a data request that starts as the text settles gets its full window')
}

function ledgerCases(): void {
  // counted types, ignored types, no tab
  for (const t of ['mainFrame', 'subFrame', 'xhr', 'script']) assert.equal(countsForPage(req(1, t)), true, t)
  for (const t of ['image', 'font', 'media', 'stylesheet', 'ping', 'webSocket', 'cspReport', 'object', 'other']) assert.equal(countsForPage(req(1, t)), false, t)
  assert.equal(countsForPage(req(1, 'xhr', null)), false, 'a request no tab made is never counted')

  const c = clock()
  const L = new RequestLedger(c.now)
  assert.equal(L.isQuiet(7), true, 'a tab with nothing recorded is quiet')
  L.started(req(1, 'xhr'))
  L.started(req(2, 'script'))
  L.started(req(3, 'image'))
  L.started(req(4, 'font'))
  L.started(req(5, 'webSocket'))
  L.started(req(6, 'xhr', null))
  assert.equal(L.inFlight(7), 2, 'only the data request and the script count')
  assert.equal(L.isQuiet(7), false)
  assert.equal(L.isQuiet(8), true, 'another tab is not held by this one')
  L.ended(3)
  L.ended(6)
  L.ended(999)
  assert.equal(L.inFlight(7), 2, 'ending an uncounted or unknown request changes nothing')
  L.ended(1)
  assert.equal(L.inFlight(7), 1, 'completed: uncounted')
  L.ended(2)
  assert.equal(L.isQuiet(7), true)

  // a redirect arrives again with the same id: one entry, its start time kept
  L.started(req(10, 'xhr'))
  c.advance(1_000)
  L.started(req(10, 'xhr'))
  assert.equal(L.entries(7).length, 1, 'a redirect keeps one entry')
  assert.equal(L.entries(7)[0].startedAt, c.now() - 1_000, 'and its first start time')
  L.ended(10)
  assert.equal(L.isQuiet(7), true, 'its one completion ends it')

  // a long request (long poll, stream) stops counting after LONG_REQUEST_MS, while a fresh one counts
  L.started(req(20, 'xhr'))
  c.advance(LONG_REQUEST_MS - 1)
  assert.equal(L.isQuiet(7), false, 'just under the limit it still counts')
  c.advance(1)
  assert.equal(L.isQuiet(7), true, 'from the limit on it no longer holds the tab')
  assert.equal(L.entries(7).length, 1, 'it is still known (its completion is matched)')
  L.started(req(21, 'xhr'))
  assert.equal(L.inFlight(7), 1, 'a fresh request beside it counts')
  L.ended(20)
  L.ended(21)
  assert.equal(L.entries(7).length, 0)

  // a new main-frame request: the old document's requests are forgotten; the new document's own
  // request counts; its redirect does not forget itself
  L.started(req(30, 'xhr'))
  L.started(req(31, 'subFrame'))
  L.started(req(32, 'mainFrame'))
  assert.deepEqual(L.entries(7).map((e) => e.id), [32], 'a new navigation forgets the old page’s requests')
  L.started(req(32, 'mainFrame'))
  assert.deepEqual(L.entries(7).map((e) => e.id), [32], 'its redirect continues it')
  L.ended(30)
  assert.deepEqual(L.entries(7).map((e) => e.id), [32], 'a late completion of a forgotten request changes nothing')
  L.ended(32)

  // a tab forgotten when it closes; other tabs keep theirs
  L.started(req(40, 'xhr', 7))
  L.started(req(41, 'xhr', 8))
  L.forgetTab(7)
  assert.equal(L.isQuiet(7), true)
  assert.equal(L.inFlight(8), 1)
  L.ended(41)
  assert.equal(L.isQuiet(8), true)
}

type BeforeListener = ((d: Electron.OnBeforeRequestListenerDetails, cb: (r: Electron.CallbackResponse) => void) => void) | null
type EndListener = ((d: { id: number }) => void) | null

function fakeSession(): { ses: HubSession; sets: string[]; before: () => BeforeListener; completed: () => EndListener; error: () => EndListener } {
  let before: BeforeListener = null
  let completed: EndListener = null
  let error: EndListener = null
  const sets: string[] = []
  const ses = {
    webRequest: {
      onBeforeRequest: (l: BeforeListener) => {
        sets.push(l ? 'before:on' : 'before:off')
        before = l
      },
      onCompleted: (l: EndListener) => {
        sets.push(l ? 'completed:on' : 'completed:off')
        completed = l
      },
      onErrorOccurred: (l: EndListener) => {
        sets.push(l ? 'error:on' : 'error:off')
        error = l
      }
    }
  } as unknown as HubSession
  return { ses, sets, before: () => before, completed: () => completed, error: () => error }
}

const details = (id: number, resourceType: string, webContentsId = 7, method = 'GET'): Electron.OnBeforeRequestListenerDetails =>
  ({ id, resourceType, webContentsId, method, url: 'https://lms.invalid/x', referrer: '', timestamp: 0, uploadData: [] }) as unknown as Electron.OnBeforeRequestListenerDetails

async function hubCases(): Promise<void> {
  const c = clock()
  const hub = new RequestHub(c.now)
  const f = fakeSession()

  // nothing installed until a tab is tracked; a session without webRequest is ignored
  assert.equal(hub.installedOn(f.ses), false)
  hub.trackTab(undefined, 1)
  hub.trackTab({} as HubSession, 1)
  hub.trackTab(f.ses, 7)
  assert.equal(hub.installedOn(f.ses), true)
  assert.deepEqual(f.sets, ['before:on', 'completed:on', 'error:on'], 'one listener per event, installed once')
  hub.trackTab(f.ses, 8)
  assert.equal(f.sets.length, 3, 'a second tab of the same session installs nothing more')

  // with no delegate every request passes at once and is counted
  const answers: Array<Electron.CallbackResponse> = []
  f.before()!(details(1, 'xhr'), (r) => answers.push(r))
  f.before()!(details(2, 'image'), (r) => answers.push(r))
  assert.deepEqual(answers, [{}, {}])
  assert.equal(hub.inFlight(7), 1)
  f.completed()!({ id: 1 })
  assert.equal(hub.isQuiet(7), true, 'onCompleted uncounts')
  f.before()!(details(3, 'script'), () => undefined)
  f.error()!({ id: 3 })
  assert.equal(hub.isQuiet(7), true, 'onErrorOccurred uncounts')

  // the save watch as a delegate: it decides; a cancel leaves the in-flight set at once
  const seen: number[] = []
  hub.setDelegate(f.ses, (d, cb) => {
    seen.push(d.id)
    if (d.method === 'POST') setTimeout(() => cb({ cancel: true }), 5)
    else cb({})
  })
  assert.equal(f.sets.length, 3, 'a delegate on an installed session does not reinstall')
  const got: Array<Electron.CallbackResponse> = []
  f.before()!(details(4, 'xhr', 7, 'POST'), (r) => got.push(r))
  assert.equal(hub.inFlight(7), 1, 'counted while the delegate decides')
  await new Promise((r) => setTimeout(r, 20))
  assert.deepEqual(got, [{ cancel: true }], 'the delegate’s answer reaches the session')
  assert.equal(hub.isQuiet(7), true, 'a cancelled request leaves the in-flight set')
  f.before()!(details(5, 'xhr'), (r) => got.push(r))
  assert.deepEqual(got[1], {})
  assert.equal(hub.inFlight(7), 1, 'a request the delegate passes is counted')
  assert.deepEqual(seen, [4, 5], 'the delegate sees every request, counted or not')
  // a delegate that throws: the request passes
  hub.setDelegate(f.ses, () => {
    throw new Error('delegate failure')
  })
  f.before()!(details(6, 'image'), (r) => got.push(r))
  assert.deepEqual(got[2], {})

  // the delegate cleared: listeners stay (the session still has tabs), nothing is held, counting goes on
  hub.setDelegate(f.ses, null)
  assert.equal(hub.installedOn(f.ses), true)
  assert.equal(f.sets.length, 3)
  f.before()!(details(7, 'xhr', 7, 'POST'), (r) => got.push(r))
  assert.deepEqual(got[3], {}, 'with the watch stopped a changing request passes')
  assert.equal(hub.inFlight(7), 2, 'counting did not stop with the watch')
  f.completed()!({ id: 5 })
  f.completed()!({ id: 7 })

  // a tab that closes is forgotten; the session's last tab removes the listeners
  f.before()!(details(8, 'xhr', 8), () => undefined)
  assert.equal(hub.inFlight(8), 1)
  hub.untrackTab(8)
  assert.equal(hub.isQuiet(8), true, 'a closed tab’s requests are forgotten')
  assert.equal(hub.installedOn(f.ses), true)
  hub.untrackTab(7)
  assert.equal(hub.installedOn(f.ses), false)
  assert.deepEqual(f.sets.slice(3), ['before:off', 'completed:off', 'error:off'], 'removed once nothing uses them')

  // a save watch on a session with no tab installs the listeners and removes them when it stops
  const g = fakeSession()
  hub.setDelegate(g.ses, (_d, cb) => cb({}))
  assert.equal(hub.installedOn(g.ses), true)
  hub.trackTab(g.ses, 9)
  hub.setDelegate(g.ses, null)
  assert.equal(hub.installedOn(g.ses), true, 'kept while the session has a tab')
  hub.untrackTab(9)
  assert.equal(hub.installedOn(g.ses), false)
  hub.setDelegate(g.ses, (_d, cb) => cb({}))
  hub.setDelegate(g.ses, null)
  assert.equal(hub.installedOn(g.ses), false, 'a watch alone: removed when it stops')
  assert.deepEqual(g.sets.filter((s) => s.startsWith('before')), ['before:on', 'before:off', 'before:on', 'before:off'])

  // the long-request rule through the hub
  const h = fakeSession()
  hub.trackTab(h.ses, 11)
  h.before()!(details(50, 'xhr', 11), () => undefined)
  assert.equal(hub.isQuiet(11), false)
  c.advance(LONG_REQUEST_MS)
  assert.equal(hub.isQuiet(11), true, 'a request never answered stops holding the tab')
  hub.untrackTab(11)
}

/**
 * Reading tabs (browser/reading-tabs.ts): a tab opened only to read sends a changing request only
 * to the site it was opened on or the site of the page it shows. The rule, then the hub's per-tab
 * guard that applies it before the session's delegate.
 */
function readingTabCases(): void {
  const tab = { openedUrl: 'https://learn.school.example/course/7/unit/3', topUrl: 'https://learn.school.example/course/7/unit/3' }
  const refuses = (method: string, url: string, t = tab): boolean => readingTabRefuses({ method, url }, t)
  // an outside tool's launch: a form sent to another site, whatever the method's name
  for (const m of ['POST', 'post', 'PUT', 'PATCH', 'DELETE']) assert.equal(refuses(m, 'https://homework.tool.example/launch?id=4'), true, m)
  // reads go anywhere
  for (const m of ['GET', 'HEAD', 'OPTIONS']) assert.equal(refuses(m, 'https://homework.tool.example/launch'), false, m)
  // the portal's own requests, on any of its hosts
  assert.equal(refuses('POST', 'https://learn.school.example/api/view'), false)
  assert.equal(refuses('POST', 'https://files.school.example/track'), false, 'another host of the same site')
  // an outside page the tab is showing may talk to itself; the opened site is still allowed (a sign-in round trip comes back to it)
  const away = { openedUrl: tab.openedUrl, topUrl: 'https://boards.example.org/b/9' }
  assert.equal(refuses('POST', 'https://api.example.org/posts', away), false)
  assert.equal(refuses('POST', 'https://learn.school.example/saml/acs', away), false)
  assert.equal(refuses('POST', 'https://homework.tool.example/launch', away), true)
  // before the first page has loaded there is no top address: only the opened site passes
  assert.equal(refuses('POST', 'https://homework.tool.example/launch', { openedUrl: tab.openedUrl, topUrl: '' }), true)
  assert.equal(refuses('POST', 'https://learn.school.example/x', { openedUrl: tab.openedUrl, topUrl: '' }), false)
  // a site once refused stays refused, even when the browser's error page stands at its address
  const afterRefusal = { openedUrl: tab.openedUrl, topUrl: 'https://homework.tool.example/launch', refusedSites: new Set(['tool.example']) }
  assert.equal(refuses('POST', 'https://homework.tool.example/launch', afterRefusal), true)
  assert.equal(refuses('POST', 'https://learn.school.example/x', afterRefusal), false)
  // country-code sites, local hosts, and what is not a web address
  assert.equal(refuses('POST', 'https://tool.ac.uk/launch', { openedUrl: 'https://vle.uni.ac.uk/c/1', topUrl: '' }), true, 'two schools under one country suffix are two sites')
  assert.equal(refuses('POST', 'http://localhost:4000/x', { openedUrl: 'http://127.0.0.1:3000/c', topUrl: 'http://127.0.0.1:3000/c' }), true)
  assert.equal(refuses('POST', 'blob:https://learn.school.example/1-2-3'), false, 'nothing leaves the computer')

  // the hub: the guard is asked before the delegate, only for its own tab, and is gone with the tab
  const c = clock()
  const hub = new RequestHub(c.now)
  const f = fakeSession()
  hub.trackTab(f.ses, 7)
  hub.trackTab(f.ses, 8)
  const seenByDelegate: number[] = []
  hub.setDelegate(f.ses, (d, cb) => {
    seenByDelegate.push(d.id)
    cb({})
  })
  hub.setTabGuard(7, (d) => d.method === 'POST')
  assert.equal(hub.hasTabGuard(7), true)
  const answers: Array<Electron.CallbackResponse> = []
  f.before()!(details(1, 'mainFrame', 7, 'POST'), (r) => answers.push(r))
  assert.deepEqual(answers, [{ cancel: true }], 'refused before it leaves')
  assert.deepEqual(seenByDelegate, [], 'the delegate is not asked about a refused request')
  assert.equal(hub.inFlight(7), 0, 'a refused request is not in flight')
  f.before()!(details(2, 'xhr', 7, 'GET'), (r) => answers.push(r))
  f.before()!(details(3, 'mainFrame', 8, 'POST'), (r) => answers.push(r))
  assert.deepEqual(answers.slice(1), [{}, {}], 'the tab’s reads pass; another tab is not guarded')
  assert.deepEqual(seenByDelegate, [2, 3])
  hub.setTabGuard(7, () => {
    throw new Error('guard broke')
  })
  f.before()!(details(4, 'xhr', 7, 'POST'), (r) => answers.push(r))
  assert.deepEqual(answers[3], {}, 'a guard that throws refuses nothing')
  hub.untrackTab(7)
  assert.equal(hub.hasTabGuard(7), false, 'gone with the tab')
}

export const suite: TestSuite = {
  name: 'Request hub (a page is ready once the requests that fill it have answered; bounded)',
  run: async (ctx) => {
    ctx.step?.('constants')
    constantsCases()
    ctx.step?.('ledger')
    ledgerCases()
    ctx.step?.('session binding')
    await hubCases()
    ctx.step?.('reading tabs')
    readingTabCases()
  }
}
