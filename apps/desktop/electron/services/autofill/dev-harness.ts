import { advanceDevClockDays } from './dev-clock'
import { mkdirSync, writeFileSync } from 'fs'
import { createServer, type IncomingMessage, type Server } from 'http'
import { dirname } from 'path'
import { app, BrowserWindow } from 'electron'
import type { PortalCompletionMode } from '@copilot/shared'
import type { HudWindowManager } from '../window'
import {
  appBrowserTabHasPopup,
  appBrowserTabToInspect,
  captureAppBrowserTabPage,
  captureBrowserUniversalActionMap,
  executeInLockedTab,
  openPortalSignInWindow
} from './browser/transport'
import { buildOpenModalDialogScript, parseOpenModalDialog } from './browser/page-dialog'
import { buildTabFieldsScript, parseTabFieldsReport } from './browser/tab-fields'
import { createAppBrowserStartHost } from './browser/app-browser-start-host'
import { capturedHandIn } from './bench/course-capture'
import { localTestbedAddress } from './bench/local-testbed'
import type { AutoFillController } from './controller'
import { redactUrlForTrace } from './flight-recorder'
import { getEvalStatus, startEvalRun, type EvalRunRequest } from './eval/runner'
import { evalIsolationProblem } from './eval/eval-mode'
import { isMockBrowserEnabled, mockBrowser } from './mock-browser'
import { agentRunMode, classifyControl, navControlDescription, previewControlClick } from './portal/safety/persist-gate'
import { isTestBuild } from './policy/execution-policy'
import type { AssignmentOverlayManager } from './overlay-window'
import type { AutoFillWindowManager } from './window'

const DEFAULT_DEV_HARNESS_PORT = 17923

export interface DevHarnessDeps {
  autofill: AutoFillController
  autofillWindow?: AutoFillWindowManager
  assignmentOverlay?: AssignmentOverlayManager
  hudWindow?: HudWindowManager
  triggerStealthCapture?: () => Promise<void>
}

function readJsonBody<T>(req: IncomingMessage): Promise<T> {
  return new Promise((resolve, reject) => {
    let body = ''
    req.on('data', (chunk) => {
      body += String(chunk)
    })
    req.on('end', () => {
      if (!body.trim()) return resolve({} as T)
      try {
        resolve(JSON.parse(body) as T)
      } catch (err) {
        reject(err)
      }
    })
    req.on('error', reject)
  })
}

/**
 * Dev-only loopback test harness (`127.0.0.1:17923`, ONLY enabled when unpacked & dev/sim mode).
 * Lets automated Simulated Student walkthroughs click real UI elements, capture native
 * screenshots, drive the embedded mock browser, and inspect Flight Recorder traces.
 */
export function startDevHarnessServer(deps: DevHarnessDeps): Server | null {
  // The same condition holds every run of this build to the test-build floor (persist-gate.ts)
  const allowDevHarness = isTestBuild({ isPackaged: app.isPackaged, env: process.env })
  if (!allowDevHarness) return null

  const { autofill, autofillWindow, assignmentOverlay, hudWindow, triggerStealthCapture } = deps
  const port = Number(process.env.DEV_HARNESS_PORT || DEFAULT_DEV_HARNESS_PORT)

  const resolveWebContents = (
    target: 'desk' | 'overlay' | 'hud' | 'browser'
  ): Electron.WebContents | null => {
    switch (target) {
      case 'desk':
        return autofillWindow?.getWebContents() ?? null
      case 'overlay':
        return assignmentOverlay?.getWebContents() ?? null
      case 'hud':
        return hudWindow?.getWebContents() ?? null
      case 'browser':
        return mockBrowser.getWebContents()
    }
  }

  // A picture of one of the app's own windows as its page is now. capturePage copies the frame the
  // compositor drew last: a change made a moment ago (a click through /student/ui) is not drawn yet,
  // and a covered, minimized or hidden window stops drawing, so its capture keeps an older frame.
  // For the capture only, background throttling is off (it is what stops a covered window drawing)
  // and two animation frames pass, which means the frame holding the current page has been drawn.
  // A window with no drawn frame to copy fails with a compositor error: it is shown without taking
  // the keyboard, asked to draw again, and captured once more.
  const PAGE_DRAWN_SCRIPT = 'new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))'
  const PAGE_DRAW_LIMIT_MS = 5_000
  const waitForPageDrawn = async (wc: Electron.WebContents): Promise<void> => {
    let timer: NodeJS.Timeout | undefined
    const limit = new Promise<false>((done) => {
      timer = setTimeout(() => done(false), PAGE_DRAW_LIMIT_MS)
    })
    try {
      const drawn = await Promise.race([wc.executeJavaScript(PAGE_DRAWN_SCRIPT) as Promise<boolean>, limit])
      if (!drawn) throw new Error(`The page did not draw within ${PAGE_DRAW_LIMIT_MS / 1000} s, so no picture was taken`)
    } finally {
      clearTimeout(timer)
    }
  }
  const captureWindowPage = async (wc: Electron.WebContents): Promise<Electron.NativeImage> => {
    const throttled = wc.getBackgroundThrottling()
    wc.setBackgroundThrottling(false)
    try {
      await waitForPageDrawn(wc)
      try {
        return await wc.capturePage()
      } catch (firstError) {
        const win = BrowserWindow.fromWebContents(wc)
        if (!win || win.isDestroyed()) throw firstError
        if (win.isMinimized()) win.restore()
        win.showInactive()
        win.moveTop()
        wc.invalidate()
        await new Promise((r) => setTimeout(r, 400))
        return await wc.capturePage()
      }
    } finally {
      if (!wc.isDestroyed()) wc.setBackgroundThrottling(throttled)
    }
  }

  // A bench request reads an https address, or — in an app on its own data folder — a portal that
  // runs on this machine (the local test bed, bench/local-testbed.ts)
  const benchAddress = (url: string | undefined): boolean =>
    /^https:\/\//i.test(url || '') || localTestbedAddress(url, app.isPackaged ? undefined : process.env.AUTOFILL_DEV_USER_DATA) !== null

  const server = createServer(async (req, res) => {
    const sendJson = (code: number, body: unknown): void => {
      res.writeHead(code, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(body, null, 2))
    }

    const urlPath = (req.url || '/').split('?')[0]

    try {
      if (req.method === 'GET' && urlPath === '/health') {
        const state = autofill.getState()
        const trace = autofill.getFlightTrace()
        return sendJson(200, {
          ok: true,
          status: state.status,
          running: state.running,
          missionStatus: state.mission?.status ?? null,
          mockSolver: process.env.MOCK_SOLVER === '1',
          mockBrowser: isMockBrowserEnabled(),
          items: (state.mission?.items ?? []).map((i) => ({
            id: i.id,
            course: i.course,
            title: i.title,
            status: i.status,
            mode: i.completionMode,
            selected: i.selected,
            filledCount: i.filledCount ?? 0,
            totalFields: i.totalFields ?? 0,
            note: i.note ?? ''
          })),
          flightLog: trace.file
        })
      }

      if (req.method === 'GET' && urlPath === '/student/state') {
        return sendJson(200, autofill.getState())
      }

      // A rehearsal's week: the Study service's clock moves forward (services/autofill/dev-clock.ts)
      if (req.method === 'POST' && urlPath === '/rehearsal/clock') {
        const payload = await readJsonBody<{ days?: number }>(req)
        try {
          return sendJson(200, { ok: true, now: advanceDevClockDays(Number(payload.days)) })
        } catch (e) {
          return sendJson(400, { ok: false, error: e instanceof Error ? e.message : String(e) })
        }
      }

      if (req.method === 'GET' && urlPath === '/trace') {
        return sendJson(200, autofill.getFlightTrace())
      }

      if (req.method === 'POST' && urlPath === '/stop') {
        autofill.stopActiveRun()
        return sendJson(200, { ok: true, stopped: true })
      }

      if (req.method === 'POST' && urlPath === '/student/reset') {
        const payload = await readJsonBody<{ clearKey?: boolean }>(req)
        const state = autofill.resetForDevStudent(payload)
        return sendJson(200, { ok: true, state })
      }

      if (req.method === 'POST' && urlPath === '/student/browser/navigate') {
        if (!isMockBrowserEnabled()) {
          return sendJson(400, { ok: false, error: 'MOCK_BROWSER=1 is not enabled' })
        }
        const payload = await readJsonBody<{ url?: string }>(req)
        if (!payload.url || !/^https?:\/\//i.test(payload.url)) {
          return sendJson(400, { ok: false, error: 'Valid http(s) url required' })
        }
        const target = await mockBrowser.navigate(payload.url)
        return sendJson(200, { ok: Boolean(target), target })
      }

      if (req.method === 'GET' && urlPath === '/student/browser/info') {
        return sendJson(200, { ok: true, target: mockBrowser.getTarget() })
      }

      // Browser transport (roadmap A4): which browser target-less calls drive, the school portal's
      // address and the signed-in state — read, or set (transport and/or portalHomeUrl, https only)
      if (urlPath === '/browser/transport' && (req.method === 'GET' || req.method === 'POST')) {
        if (req.method === 'POST') {
          const payload = await readJsonBody<{ transport?: string; portalHomeUrl?: string }>(req)
          if (payload.transport === undefined && payload.portalHomeUrl === undefined) {
            return sendJson(400, { ok: false, error: 'send "transport" and/or "portalHomeUrl"' })
          }
          if (payload.transport !== undefined && payload.transport !== 'student-browser' && payload.transport !== 'app-browser') {
            return sendJson(400, { ok: false, error: 'transport must be "student-browser" or "app-browser"' })
          }
          if (payload.portalHomeUrl !== undefined) {
            const raw = typeof payload.portalHomeUrl === 'string' ? payload.portalHomeUrl.trim() : null
            if (raw === null || (raw && !/^https:\/\//i.test(raw)) || !autofill.setPortalHomeUrl(raw)) {
              return sendJson(400, { ok: false, error: 'portalHomeUrl must be an https url (or "" to clear it)' })
            }
          }
          if (payload.transport === 'student-browser' || payload.transport === 'app-browser') autofill.setBrowserTransport(payload.transport)
        }
        const st = autofill.getState()
        return sendJson(200, {
          ok: true,
          transport: autofill.getBrowserTransport(),
          portalHomeUrl: st.portalHomeUrl ? redactUrlForTrace(st.portalHomeUrl) : '',
          signIn: autofill.getSchoolSignIn()
        })
      }

      // Signed in to the school in the app's own browser: the last known state, or ?check=1 to open
      // the portal's home address in a tab that is not shown and decide again (reads only)
      if (req.method === 'GET' && urlPath === '/browser/sign-in') {
        const check = /(?:^|&)check=1(?:&|$)/.test((req.url || '').split('?')[1] || '')
        if (check) await autofill.checkSchoolSignIn()
        const st = autofill.getState()
        return sendJson(200, {
          ok: true,
          portalHomeUrl: st.portalHomeUrl ? redactUrlForTrace(st.portalHomeUrl) : '',
          signIn: autofill.getSchoolSignIn()
        })
      }

      // The app browser's visible sign-in window (the student signs in by hand; nothing is typed).
      // No url: the saved school portal address, as the Settings button does.
      if (req.method === 'POST' && urlPath === '/browser/sign-in') {
        const payload = await readJsonBody<{ url?: string }>(req)
        if (payload.url === undefined) {
          const opened = autofill.openSchoolSignIn()
          return sendJson(opened.ok ? 200 : 400, opened)
        }
        if (!payload.url || !/^https:\/\//i.test(payload.url)) {
          return sendJson(400, { ok: false, error: 'An https url is required' })
        }
        const tab = openPortalSignInWindow(payload.url)
        if (!tab) return sendJson(400, { ok: false, error: 'The sign-in window could not be opened' })
        return sendJson(200, {
          ok: true,
          tab: { appName: tab.appName, engine: tab.engine, windowId: tab.windowId, tabId: tab.tabId, url: redactUrlForTrace(tab.url) }
        })
      }

      if (req.method === 'POST' && urlPath === '/student/ui') {
        const payload = await readJsonBody<{
          target?: 'desk' | 'overlay' | 'hud' | 'browser'
          script?: string
        }>(req)
        const target = payload.target || 'desk'
        // A page's pop-up waits on the status bar for the STUDENT's click: no script runs there meanwhile
        if (target === 'overlay' && assignmentOverlay?.getState().pagePopup) {
          return sendJson(409, { ok: false, error: 'A page pop-up is waiting for the student on the status bar; only their click answers it.' })
        }
        const wc = resolveWebContents(target)
        if (!wc) {
          return sendJson(404, { ok: false, error: `Window "${target}" is not open` })
        }
        if (!payload.script) {
          return sendJson(400, { ok: false, error: 'script is required' })
        }
        const result = await wc.executeJavaScript(payload.script, true)
        return sendJson(200, { ok: true, result })
      }

      // Roadmap M3: copy-paste baseline on the app's own key (dev builds only)
      if (req.method === 'POST' && urlPath === '/bench/baseline') {
        const payload = await readJsonBody<{ prompt?: string; taskRole?: 'solve-turbo' | 'deliverable' }>(req)
        if (!payload.prompt || !payload.prompt.trim()) return sendJson(400, { ok: false, error: 'prompt is required' })
        return sendJson(200, await autofill.runBenchmarkBaseline({ prompt: payload.prompt, taskRole: payload.taskRole }))
      }

      if (req.method === 'POST' && urlPath === '/bench/item') {
        const payload = await readJsonBody<{ id?: string; title?: string; course?: string; url?: string; itemType?: string; remove?: boolean }>(req)
        if (!payload.id) return sendJson(400, { ok: false, error: 'id is required' })
        if (!/^bench_/i.test(payload.id)) return sendJson(400, { ok: false, error: 'only bench_ items can be added or removed here' })
        if (payload.remove) {
          autofill.removeMissionItems([payload.id])
          return sendJson(200, { ok: true, removed: payload.id })
        }
        if (!payload.title || !payload.course || !payload.url) return sendJson(400, { ok: false, error: 'title, course and url are required' })
        try {
          autofill.addBenchmarkItem({ id: payload.id, title: payload.title, course: payload.course, url: payload.url, itemType: payload.itemType })
          return sendJson(200, { ok: true, added: payload.id })
        } catch (err) {
          return sendJson(400, { ok: false, error: err instanceof Error ? err.message : String(err) })
        }
      }

      if (req.method === 'POST' && urlPath === '/bench/research') {
        const payload = await readJsonBody<{ assignmentTitle?: string; instructions?: string; course?: string }>(req)
        if (!payload.instructions || !payload.instructions.trim()) return sendJson(400, { ok: false, error: 'instructions are required' })
        return sendJson(
          200,
          await autofill.runResearchProbe({
            assignmentTitle: payload.assignmentTitle || 'Assignment',
            instructions: payload.instructions,
            course: payload.course
          })
        )
      }

      // Course grounding benchmark: capture a course (live, read-only) or replay it offline
      if (req.method === 'POST' && urlPath === '/bench/course') {
        const payload = await readJsonBody<{
          mode?: 'capture' | 'replay'
          course?: string
          /** `handIn` / `handInFileTypes`: how the checklist item says the work is handed in (kept with the capture) */
          assignments?: Array<{ id: string; title: string; url: string; itemType?: string; isDeliverable?: boolean; handIn?: unknown; handInFileTypes?: unknown }>
          /** AI ranking/navigation; in a capture also the task chooser for an editor no word rule opens (default true) */
          ai?: boolean
          judge?: boolean
          ids?: string[]
          sequential?: boolean
          /** capture only: 'item-acts' = saved editor states of open-writing pages, no grounding run; 'pages' = each page as it opens, nothing clicked */
          only?: 'item-acts' | 'pages'
          /** saves to `<course>--<label>`: a second capture that leaves the first untouched */
          label?: string
          /** capture only: 'outline' = the course is read by the generic outline reader, the portal's connector left out */
          reader?: 'outline'
          /** capture only: through the scrubber a past-course read of this course left (POST /bench/past-courses) */
          scrub?: boolean
        }>(req)
        if (payload.mode !== 'capture' && payload.mode !== 'replay') return sendJson(400, { ok: false, error: 'mode must be capture or replay' })
        if (!payload.course) return sendJson(400, { ok: false, error: 'course is required' })
        const assignments = (payload.assignments || [])
          .filter((a) => a && a.id && a.title && benchAddress(a.url))
          .map((a) => ({ id: a.id, title: a.title, url: a.url, itemType: a.itemType, isDeliverable: Boolean(a.isDeliverable), ...capturedHandIn(a) }))
        const res = autofill.startCourseGroundingBench({
          mode: payload.mode,
          course: payload.course,
          assignments,
          ai: payload.ai,
          judge: payload.judge,
          ids: payload.ids,
          sequential: payload.sequential,
          only: payload.only === 'item-acts' || payload.only === 'pages' ? payload.only : undefined,
          label: typeof payload.label === 'string' ? payload.label : undefined,
          reader: payload.reader === 'outline' ? 'outline' : undefined,
          scrub: payload.scrub === true
        })
        return sendJson(res.ok ? 200 : 400, { ok: res.ok, error: res.error, started: res.ok })
      }

      // Course-first lookup, live and read-only, for a list of assignments (bench/course-first-probe.ts)
      if (req.method === 'POST' && urlPath === '/bench/course-first') {
        const payload = await readJsonBody<{
          course?: string
          courseUrl?: string
          assignments?: Array<{ id: string; title: string; url: string; itemType?: string; isDeliverable?: boolean; handIn?: unknown; handInFileTypes?: unknown }>
          /** 'outline': the generic outline reader reads the course, the portal's connector left out */
          reader?: 'outline'
          /** only look at the table of contents the outline reader would walk: nothing clicked, no assignment opened */
          look?: boolean
        }>(req)
        if (!payload.course) return sendJson(400, { ok: false, error: 'course is required' })
        const assignments = (payload.assignments || [])
          .filter((a) => a && a.id && a.title && benchAddress(a.url))
          .map((a) => ({ id: a.id, title: a.title, url: a.url, itemType: a.itemType, isDeliverable: Boolean(a.isDeliverable), ...capturedHandIn(a) }))
        const res = autofill.startCourseFirstProbe({ course: payload.course, courseUrl: payload.courseUrl, assignments, reader: payload.reader === 'outline' ? 'outline' : undefined, look: payload.look === true })
        return sendJson(res.ok ? 200 : 400, { ok: res.ok, error: res.error, started: res.ok })
      }

      // Test bed only (bench/local-testbed.ts): loads one address of a portal running on THIS
      // machine in an app-browser tab never shown, then closes the tab. Refused unless the app is
      // on its own data folder and the address is plain http on localhost / 127.0.0.1.
      // `keep: true` leaves the tab open: the stand-in for a page the student opened themselves
      // (an attempt they started), so a run can be watched on it. A GET like any other.
      if (req.method === 'POST' && urlPath === '/testbed/open-local') {
        const payload = await readJsonBody<{ url?: string; keep?: boolean }>(req)
        const url = localTestbedAddress(payload.url, app.isPackaged ? undefined : process.env.AUTOFILL_DEV_USER_DATA)
        if (!url) {
          return sendJson(400, { ok: false, error: 'only an http address on this machine, in an app started on its own data folder' })
        }
        const host = createAppBrowserStartHost()
        const ctl = new AbortController()
        const tab = await host.openHidden(url, ctl.signal)
        if (!tab) return sendJson(400, { ok: false, error: 'the address could not be loaded' })
        const settledOn = redactUrlForTrace(tab.url)
        if (payload.keep !== true) await host.closeTab(tab).catch(() => undefined)
        return sendJson(200, { ok: true, settledOn, kept: payload.keep === true })
      }

      // The shape (never the values) of a read-only GET on the portal's own site
      if (req.method === 'POST' && urlPath === '/bench/portal-get-shape') {
        const payload = await readJsonBody<{ path?: string }>(req)
        if (!payload.path || !payload.path.startsWith('/')) return sendJson(400, { ok: false, error: 'path is required' })
        return sendJson(200, await autofill.portalGetShape(payload.path))
      }

      // What each mapped course's own data says is due (read-only, no page opened, no model call)
      if (req.method === 'GET' && urlPath === '/bench/due-list') {
        const res = await autofill.listCoursesDue()
        return sendJson(res.ok ? 200 : 400, res)
      }

      // The student's courses on the portal, past ones included (read-only; controller/past-course-bench.ts)
      if (req.method === 'GET' && urlPath === '/bench/enrolled-courses') {
        const res = await autofill.listEnrolledCourses()
        return sendJson(res.ok ? 200 : 400, res)
      }

      // Chosen courses saved as eval course snapshots, private words taken out (runs in the background)
      if (urlPath === '/bench/past-courses' && (req.method === 'GET' || req.method === 'POST')) {
        if (req.method === 'GET') return sendJson(200, autofill.pastCourseReport())
        const payload = await readJsonBody<{ ous?: unknown }>(req)
        const ous = Array.isArray(payload.ous) ? payload.ous.map(String).filter((s) => /^\d+$/.test(s)) : []
        if (!ous.length) return sendJson(400, { ok: false, error: 'ous: the org unit ids of the courses to save' })
        const res = autofill.startPastCourseSnapshots(ous)
        return sendJson(res.ok ? 200 : 400, { ...res, started: res.ok })
      }

      // Offline eval run (docs/quality/process.md §0): only in an app started with AUTOFILL_EVAL=1
      if (req.method === 'POST' && urlPath === '/eval/run') {
        const access = autofill.evalAccess()
        // Refused unless eval mode is on AND the app data folder is an isolated temp folder
        if (!access) return sendJson(400, { ok: false, error: evalIsolationProblem() ?? 'eval access unavailable' })
        const payload = await readJsonBody<EvalRunRequest>(req)
        const res = startEvalRun(access, payload)
        return sendJson(res.ok ? 200 : 409, res)
      }

      if (req.method === 'GET' && urlPath === '/eval/status') {
        return sendJson(200, { ok: true, ...getEvalStatus() })
      }

      // The answer fields the app sees in the app-browser tab the last task worked in (else the most
      // recently used app tab): label, kind, rich text, text length, block counts; never a value
      // beyond its first 60 characters. Read only: nothing is stamped, typed, clicked or shown.
      if (req.method === 'GET' && urlPath === '/browser/tab-fields') {
        const tab = await appBrowserTabToInspect(autofill.getLastTaskTab())
        if (!tab) return sendJson(404, { ok: false, error: 'No tab of the app browser is open on a web address' })
        if (appBrowserTabHasPopup(tab)) {
          return sendJson(409, { ok: false, error: 'A page pop-up is waiting for the student in that tab; nothing runs there until they answer it.' })
        }
        const report = parseTabFieldsReport(await executeInLockedTab(tab, buildTabFieldsScript()))
        if (!report) return sendJson(500, { ok: false, error: 'The page did not answer with its fields' })
        return sendJson(200, {
          ok: true,
          tab: { tabId: tab.tabId, title: tab.title, url: redactUrlForTrace(report.url || tab.url) },
          stamped: report.stamped,
          fields: report.fields
        })
      }

      // A dialog the page has open over itself in that same tab, and every dialog element the probe
      // looked at (role, modal or not, shown or not, size; labels 60 characters at most). Read only.
      if (req.method === 'GET' && urlPath === '/browser/tab-dialog') {
        const tab = await appBrowserTabToInspect(autofill.getLastTaskTab())
        if (!tab) return sendJson(404, { ok: false, error: 'No tab of the app browser is open on a web address' })
        if (appBrowserTabHasPopup(tab)) {
          return sendJson(409, { ok: false, error: 'A page pop-up is waiting for the student in that tab; nothing runs there until they answer it.' })
        }
        const raw = await executeInLockedTab(tab, buildOpenModalDialogScript())
        let seen: unknown = []
        try {
          seen = (JSON.parse(String(raw)) as { seen?: unknown }).seen ?? []
        } catch {
          /* not the script's JSON: no dialog known */
        }
        return sendJson(200, { ok: true, tab: { tabId: tab.tabId, title: tab.title }, dialog: parseOpenModalDialog(raw), seen })
      }

      // The controls the app sees in that same tab and what the click gate makes of each: label (60
      // characters at most), role, where a link goes (no query), the structure flags, the effect the
      // gate reads and whether Review First may click it. Nothing is clicked, typed or shown; the
      // page's controls get the app's own marker attribute, as on any read before a click.
      if (req.method === 'GET' && urlPath === '/browser/tab-actions') {
        const tab = await appBrowserTabToInspect(autofill.getLastTaskTab())
        if (!tab) return sendJson(404, { ok: false, error: 'No tab of the app browser is open on a web address' })
        if (appBrowserTabHasPopup(tab)) {
          return sendJson(409, { ok: false, error: 'A page pop-up is waiting for the student in that tab; nothing runs there until they answer it.' })
        }
        const map = await captureBrowserUniversalActionMap(tab)
        if (!map) return sendJson(500, { ok: false, error: 'The page did not answer with its controls' })
        return sendJson(200, {
          ok: true,
          tab: { tabId: tab.tabId, title: tab.title, url: redactUrlForTrace(map.url || tab.url) },
          controls: map.elements.map((el) => {
            const d = navControlDescription(el)
            const c = classifyControl(d)
            return {
              id: el.id,
              role: el.role,
              label: (el.label || '').slice(0, 60),
              href: el.href ? redactUrlForTrace(el.href) : '',
              ...(el.postsAnswers ? { postsAnswers: true } : {}),
              ...(el.sendsChange ? { sendsChange: true } : {}),
              ...(el.paymentForm ? { paymentForm: true } : {}),
              ...(el.scope ? { scope: el.scope } : {}),
              ...(el.evidence ? { evidence: el.evidence } : {}),
              effect: c.effect,
              reason: c.reason,
              reviewFirstMayClick: previewControlClick(d, 'fill-and-review').allowed
            }
          })
        })
      }

      if (req.method === 'POST' && urlPath === '/student/screenshot') {
        const payload = await readJsonBody<{
          target?: 'desk' | 'overlay' | 'hud' | 'browser' | 'portal-tab'
          outPath?: string
        }>(req)
        const target = payload.target || 'desk'
        // The page of the app-browser tab the last task worked in (else the most recently used one),
        // captured as it is: not shown, not brought forward, not changed
        if (target === 'portal-tab') {
          if (!payload.outPath) return sendJson(400, { ok: false, error: 'outPath is required' })
          const tab = await appBrowserTabToInspect(autofill.getLastTaskTab())
          const image = tab ? await captureAppBrowserTabPage(tab) : null
          if (!tab || !image) return sendJson(404, { ok: false, error: 'No tab of the app browser is open on a web address' })
          mkdirSync(dirname(payload.outPath), { recursive: true })
          writeFileSync(payload.outPath, image.toPNG())
          return sendJson(200, {
            ok: true,
            outPath: payload.outPath,
            size: image.getSize(),
            tab: { tabId: tab.tabId, title: tab.title, url: redactUrlForTrace(tab.url) }
          })
        }
        const wc = resolveWebContents(target)
        if (!wc) {
          return sendJson(404, { ok: false, error: `Window "${target}" is not open` })
        }
        if (!payload.outPath) {
          return sendJson(400, { ok: false, error: 'outPath is required' })
        }
        const image = await captureWindowPage(wc)
        mkdirSync(dirname(payload.outPath), { recursive: true })
        writeFileSync(payload.outPath, image.toPNG())
        return sendJson(200, { ok: true, outPath: payload.outPath, size: image.getSize() })
      }

      if (req.method === 'POST' && urlPath === '/student/stealth-capture') {
        if (!triggerStealthCapture) {
          return sendJson(400, { ok: false, error: 'Stealth capture callback unavailable' })
        }
        await triggerStealthCapture()
        return sendJson(200, { ok: true })
      }

      if (req.method === 'POST' && urlPath === '/run-cengage') {
        const payload = await readJsonBody<{ titleMatch?: string; mode?: PortalCompletionMode }>(req)
        const titleMatch = payload.titleMatch || 'CH11 H.W.'
        // A harness run is started by an agent: Review First unless the owner started the app with
        // AUTOFILL_DEV_ALLOW_SUBMIT=1 (persist-gate.ts `agentRunMode`). No mode means Review First.
        const { mode, downgraded } = agentRunMode(payload.mode, process.env.AUTOFILL_DEV_ALLOW_SUBMIT === '1')
        const prep = autofill.prepareScopedCengageTask(titleMatch, mode)
        if (!prep.ok) {
          return sendJson(400, prep)
        }
        void autofill.runMission()
        return sendJson(200, { ok: true, itemId: prep.itemId, title: prep.title, mode, downgradedToReviewFirst: downgraded })
      }

      sendJson(404, { ok: false, error: 'Not found' })
    } catch (err) {
      sendJson(500, {
        ok: false,
        error: err instanceof Error ? err.message : String(err)
      })
    }
  })

  server.on('error', (err) => {
    console.warn('[DevHarness] Could not bind loopback harness:', err.message)
  })
  server.listen(port, '127.0.0.1', () => {
    console.log(`[DevHarness] Loopback test harness ready on http://127.0.0.1:${port}`)
  })
  return server
}
