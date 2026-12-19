/**
 * Embedded external tools (LTI frames) — perceive, decide, follow. Synthetic, generic fixtures only.
 *
 * Two local origins (two servers on 127.0.0.1, different ports) stand in for "the portal" and "an
 * external tool". The portal's shell page embeds the tool through a custom element whose shadow root
 * holds a same-origin launch frame that auto-posts to the tool — after which the frame is
 * cross-origin, exactly the real pattern. Zero network/API calls beyond 127.0.0.1.
 */
import assert from 'node:assert/strict'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import type { BrowserWindow } from 'electron'
import { buildExtractorScript } from '../../electron/services/autofill/browser/dom-extractor'
import type {
  DomPageSnapshot,
  EmbeddedFrameInfo,
  EmbeddedFrameScan
} from '../../electron/services/autofill/browser/types'
import {
  decideEmbeddedToolFollow,
  decideEmbeddedToolForScout,
  decideEmbeddedToolForSnapshot,
  isEmbeddedDocumentFrame
} from '../../electron/services/autofill/portal/fallback/embedded-frames'
import { buildPortalScoutScript } from '../../electron/services/autofill/portal/mission/page-scripts'
import { loginWallReason } from '../../electron/services/autofill/portal/course/course-discovery'
import { mockBrowser } from '../../electron/services/autofill/mock-browser'
import { captureExternalPortalScout } from '../../electron/services/autofill/browser/transport-applescript'
import { recaptureBrowserDomSnapshot } from '../../electron/services/autofill/browser/step-submit'
import {
  followEmbeddedToolFromSnapshot,
  scoutThroughEmbeddedTool
} from '../../electron/services/autofill/portal/fallback/embedded-tool-follow'
import type { PortalScoutSnapshot } from '../../electron/services/autofill/portal/types'
import type { TestSuite } from './suites'

// ---------------------------------------------------------------------------------------------
// Pure decision
// ---------------------------------------------------------------------------------------------

function frame(p: Partial<EmbeddedFrameInfo>): EmbeddedFrameInfo {
  return {
    src: '',
    resolvedSrc: 'https://tool.example.org/launch?x=1',
    title: '',
    shadowDepth: 0,
    frameDepth: 0,
    width: 1000,
    height: 700,
    areaShare: 0.6,
    visible: true,
    readable: false,
    crossOrigin: true,
    textLength: 0,
    ...p
  }
}

function scan(ownTextLength: number, frames: EmbeddedFrameInfo[]): EmbeddedFrameScan {
  return { ownTextLength, viewportWidth: 1280, viewportHeight: 900, frames }
}

function runDecisionTests(): void {
  const page = 'https://portal.example.edu/content/7/view'
  const follow = (s: EmbeddedFrameScan, fields = 0, followed: string[] = []): ReturnType<typeof decideEmbeddedToolFollow> =>
    decideEmbeddedToolFollow({ scan: s, pageUrl: page, answerableFieldCount: fields, alreadyFollowed: followed })

  const shell = follow(scan(20, [frame({ shadowDepth: 2 })]))
  assert.ok(shell.follow, `shell around a cross-origin tool is followed (${shell.reason})`)
  assert.equal(shell.url, 'https://tool.example.org/launch?x=1')
  assert.match(shell.reason, /2 shadow root/)

  // Small frames: analytics pixel, standard ad unit, tiny badge — never a tool
  assert.ok(!follow(scan(20, [frame({ width: 1, height: 1, areaShare: 0 })])).follow, 'tracking pixel')
  assert.ok(!follow(scan(20, [frame({ width: 300, height: 250, areaShare: 0.065 })])).follow, 'IAB ad unit')
  assert.ok(!follow(scan(20, [frame({ width: 180, height: 90, areaShare: 0.01 })])).follow, 'badge-sized frame')
  assert.ok(!follow(scan(20, [frame({ visible: false })])).follow, 'hidden frame')

  // The page has its own work / content
  assert.ok(!follow(scan(20, [frame({})]), 2).follow, 'page with its own fields stays')
  assert.ok(!follow(scan(3000, [frame({ areaShare: 0.6 })])).follow, 'page with real content stays')
  assert.ok(follow(scan(900, [frame({ areaShare: 0.6 })])).follow, 'frame filling the view + a little page chrome text is still a shell')
  assert.ok(!follow(scan(900, [frame({ width: 400, height: 300, areaShare: 0.1 })])).follow, 'small frame + some text is not a shell')

  // Readable same-origin frames are perceived in place; documents go to grounding
  assert.ok(!follow(scan(20, [frame({ readable: true, crossOrigin: false, textLength: 1800 })])).follow, 'readable frame stays inline')
  assert.ok(follow(scan(20, [frame({ readable: true, crossOrigin: false, textLength: 0 })])).follow, 'readable but empty (launching) frame is followed')
  assert.ok(!follow(scan(20, [frame({ resolvedSrc: 'https://files.example.edu/f/guide.pdf' })])).follow, 'embedded PDF is a document')
  assert.ok(isEmbeddedDocumentFrame(frame({ resolvedSrc: 'https://viewer.example.org/web/viewer.html?file=%2Fdocs%2Fspec.docx' })))
  assert.ok(isEmbeddedDocumentFrame(frame({ readable: true, contentType: 'application/pdf' })))
  assert.ok(!isEmbeddedDocumentFrame(frame({})))

  // Ambiguity / loops / self
  assert.ok(!follow(scan(20, [frame({}), frame({ resolvedSrc: 'https://other.example.org/a', width: 900, height: 650 })])).follow, 'two comparable tools: let the navigator choose')
  assert.ok(follow(scan(20, [frame({}), frame({ resolvedSrc: 'https://ads.example.net/x', width: 300, height: 250, areaShare: 0.06 })])).follow, 'tool + ad: tool wins')
  assert.ok(!follow(scan(20, [frame({})]), 0, ['https://tool.example.org/launch?x=1']).follow, 'never followed twice')
  assert.ok(!follow(scan(20, [frame({ resolvedSrc: page })])).follow, 'frame of the page itself')
  assert.ok(!follow(scan(20, [frame({ resolvedSrc: 'about:blank' })])).follow, 'frame without a web address')
  assert.ok(!follow(scan(20, [])).follow && !decideEmbeddedToolFollow({ scan: undefined, pageUrl: page, answerableFieldCount: 0 }).follow)

  // Snapshot adapter: search boxes don't count as the page's own work; question blocks do
  const snapBase = { url: page, embeddedFrames: scan(20, [frame({})]) }
  assert.ok(decideEmbeddedToolForSnapshot({ ...snapBase, fields: [{ id: 'a', kind: 'text', label: 'Search courses' }] }).follow)
  assert.ok(!decideEmbeddedToolForSnapshot({ ...snapBase, fields: [{ id: 'a', kind: 'text', label: 'Your answer' }] }).follow)
  assert.ok(
    !decideEmbeddedToolForSnapshot({
      ...snapBase,
      fields: [],
      stepSubmitGroups: [
        { groupId: 'Q1', label: 'Submit Answer', heading: 'Q1', unansweredFieldIds: [], incorrectFieldIds: [], filledInputCount: 0, submissionState: 'unknown', remainingAttempts: null }
      ]
    }).follow
  )
}

// ---------------------------------------------------------------------------------------------
// DOM perception + follow (two local origins)
// ---------------------------------------------------------------------------------------------

interface Origins {
  portal: string
  tool: string
  close: () => Promise<void>
}

const TOOL_HOME = (portal: string): string => `<!doctype html><html><head><title>Course Home · Practice Platform</title></head><body>
<header role="banner"><nav>Home | Assignments | Grades | Help</nav></header>
<main>
  <h1>Intro to Sample Science — Home</h1>
  <section aria-label="Assignments"><h2>Current Assignments</h2>
    <table><tr><th>Name</th><th>Due</th></tr>
      <tr><td><a href="/assignment/41">Unit 4 Problem Set</a></td><td>Thu, Dec 12, 2030, 11:59 PM</td></tr>
      <tr><td><a href="/assignment/42">Unit 5 Reading Check</a></td><td>Mon, Dec 16, 2030, 11:59 PM</td></tr>
    </table>
  </section>
  <p>Back to <a href="${portal}/home">your school</a>.</p>
</main></body></html>`

async function startOrigins(): Promise<Origins> {
  let portal = ''
  let tool = ''
  const toolSrv = http.createServer((req, res) => {
    res.setHeader('content-type', 'text/html; charset=utf-8')
    if ((req.url || '').startsWith('/course-home')) return res.end(TOOL_HOME(portal))
    if ((req.url || '').startsWith('/ad')) return res.end('<!doctype html><body style="margin:0;background:#eee">Ad</body>')
    res.statusCode = 404
    res.end('not found')
  })
  const pad = '<p>' + 'Read the chapter and take notes on each key idea before the lab session. '.repeat(24) + '</p>'
  const portalSrv = http.createServer((req, res) => {
    res.setHeader('content-type', 'text/html; charset=utf-8')
    const u = req.url || ''
    if (u.startsWith('/launch')) {
      // A standard tool launch: an auto-posting form (LTI 1.3 style id_token) to the external tool
      return res.end(`<!doctype html><body><form id="f" method="post" action="${tool}/course-home">
<input type="hidden" name="id_token" value="synthetic"><input type="hidden" name="state" value="s"></form>
<script>document.getElementById('f').submit()</script></body>`)
    }
    if (u.startsWith('/shell-nested')) {
      // Frame two shadow roots deep, pointing straight at the cross-origin tool
      return res.end(`<!doctype html><html><head><title>Week 3 · Practice</title></head><body style="margin:0">
<course-viewer><template shadowrootmode="open"><div><tool-embed><template shadowrootmode="open">
<iframe title="External tool" src="${tool}/course-home" style="border:0;width:96vw;height:85vh"></iframe>
</template></tool-embed></div></template></course-viewer></body></html>`)
    }
    if (u.startsWith('/shell')) {
      // Custom element whose shadow root holds a same-origin launch frame filling the content area
      return res.end(`<!doctype html><html><head><title>Homework Platform</title></head><body style="margin:0">
<nav role="navigation">Course Home | Content | Grades | Classlist</nav>
<h2>Homework Platform</h2>
<tool-launch launch-url="/launch?c=9"><template shadowrootmode="open"><div>
<iframe title="launch" allow="fullscreen" src="/launch?c=9" style="border:0;width:98vw;height:80vh"></iframe>
</div></template></tool-launch></body></html>`)
    }
    if (u.startsWith('/article-with-ad')) {
      return res.end(`<!doctype html><html><head><title>Lab 2 Instructions</title></head><body>
<h1>Lab 2 — Instructions</h1>${pad}
<iframe src="${tool}/ad" width="300" height="250" style="border:0"></iframe>
<iframe src="${tool}/ad" width="1" height="1" style="border:0"></iframe>
</body></html>`)
    }
    if (u.startsWith('/inner-quiz')) {
      return res.end(`<!doctype html><body><p>Question 1. What is the boiling point of water at sea level, in degrees Celsius?</p>
<label for="ans">Your answer</label><input id="ans" type="text"></body>`)
    }
    if (u.startsWith('/readable')) {
      return res.end(`<!doctype html><html><head><title>Quiz</title></head><body style="margin:0">
<iframe src="/inner-quiz" style="border:0;width:96vw;height:80vh"></iframe></body></html>`)
    }
    res.statusCode = 404
    res.end('not found')
  })
  const listen = (srv: http.Server): Promise<string> =>
    new Promise((r) => srv.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${(srv.address() as AddressInfo).port}`)))
  portal = await listen(portalSrv)
  tool = await listen(toolSrv)
  return {
    portal,
    tool,
    close: async () => {
      await new Promise<void>((r) => portalSrv.close(() => r()))
      await new Promise<void>((r) => toolSrv.close(() => r()))
    }
  }
}

async function settle(win: BrowserWindow, url: string, untilUrlStartsWith?: string): Promise<void> {
  await win.loadURL(url)
  const deadline = Date.now() + 5000
  // Wait for frames' launches to land (auto-post inside the frame)
  while (Date.now() < deadline) {
    const frames = win.webContents.mainFrame.framesInSubtree
    const landed = untilUrlStartsWith ? frames.some((f) => f.url.startsWith(untilUrlStartsWith)) : true
    if (landed && !win.webContents.isLoading()) break
    await new Promise((r) => setTimeout(r, 100))
  }
  await new Promise((r) => setTimeout(r, 150))
}

async function snapshotOf(win: BrowserWindow, url: string): Promise<DomPageSnapshot> {
  const raw = JSON.parse(await win.webContents.executeJavaScript(buildExtractorScript())) as DomPageSnapshot
  return { ...raw, url, fields: raw.fields || [], stepSubmitGroups: raw.stepSubmitGroups || [] }
}

async function scoutOf(win: BrowserWindow): Promise<PortalScoutSnapshot> {
  return JSON.parse(await win.webContents.executeJavaScript(buildPortalScoutScript())) as PortalScoutSnapshot
}

async function runDomTests(newWindow: () => BrowserWindow, o: Origins): Promise<void> {
  const win = newWindow()

  // 0) A password field inside a folded-away dialog is not a sign-in wall; a shown one is.
  //    (A real signed-in assignment page carried one and was skipped as "signed out", 2026-12-12.)
  {
    const page = (dialogStyle: string): string =>
      'data:text/html;charset=utf-8,' +
      encodeURIComponent(
        `<!DOCTYPE html><html><head><title>Short paper</title></head><body><main><h1>Short paper</h1>` +
          `<p>${'Write two pages on the reading. '.repeat(20)}</p><form><textarea aria-label="Comments"></textarea></form></main>` +
          `<div style="${dialogStyle}"><form><label>Confirm <input type="password" name="p"></label><input type="text" name="u"></form></div></body></html>`
      )
    await win.loadURL(page('display:none'))
    const folded = await scoutOf(win)
    assert.equal(folded.hasPasswordInput, false, 'a password field in a hidden dialog is not shown')
    assert.equal(folded.formControlCount, 1, 'only the shown control is counted')
    assert.equal(loginWallReason(folded), null, 'the assignment page is not a sign-in wall')
    await win.loadURL(page('visibility:hidden'))
    assert.equal((await scoutOf(win)).hasPasswordInput, false, 'nor in an invisible one')
    await win.loadURL(page(''))
    const shown = await scoutOf(win)
    assert.equal(shown.hasPasswordInput, true, 'a shown password field still counts')
    assert.equal(loginWallReason(shown), 'password-field')
  }

  // 1) Custom element → shadow root → same-origin launch frame that auto-posts cross-origin
  await settle(win, `${o.portal}/shell`, o.tool)
  const shellSnap = await snapshotOf(win, `${o.portal}/shell`)
  const shellFrames = shellSnap.embeddedFrames!
  assert.ok(shellFrames, 'extractor reports embedded frames')
  assert.equal(shellFrames.frames.length, 1)
  const f0 = shellFrames.frames[0]
  assert.equal(f0.shadowDepth, 1, 'frame found inside the custom element shadow root')
  assert.equal(f0.readable, false, 'launched tool is cross-origin (unreadable)')
  assert.ok(f0.areaShare > 0.5, `frame fills the content area (${f0.areaShare})`)
  assert.ok(shellFrames.ownTextLength < 100, `navigation chrome is not page content (${shellFrames.ownTextLength})`)
  const shellDecision = decideEmbeddedToolForSnapshot(shellSnap)
  assert.ok(shellDecision.follow, `task run follows the tool (${shellDecision.reason})`)
  assert.ok(shellDecision.url!.startsWith(`${o.portal}/launch`), 'the frame address (launch) is what gets opened')
  const shellScout = await scoutOf(win)
  const scoutDecision = decideEmbeddedToolForScout(shellScout)
  assert.ok(scoutDecision.follow, `sweep follows the tool (${scoutDecision.reason})`)

  // 2) Nested shadow roots, frame points straight at the cross-origin tool
  await settle(win, `${o.portal}/shell-nested`, o.tool)
  const nested = await snapshotOf(win, `${o.portal}/shell-nested`)
  assert.equal(nested.embeddedFrames?.frames[0]?.shadowDepth, 2, 'frame two shadow roots deep')
  assert.equal(nested.embeddedFrames?.frames[0]?.crossOrigin, true)
  const nestedDecision = decideEmbeddedToolForSnapshot(nested)
  assert.ok(nestedDecision.follow && nestedDecision.url!.startsWith(`${o.tool}/course-home`), nestedDecision.reason)

  // 3) Real content + an ad unit + a tracking pixel → never followed
  await settle(win, `${o.portal}/article-with-ad`)
  const article = await snapshotOf(win, `${o.portal}/article-with-ad`)
  assert.equal(article.embeddedFrames?.frames.length, 2)
  assert.ok(!decideEmbeddedToolForSnapshot(article).follow, 'article with an ad frame stays')
  assert.ok(!decideEmbeddedToolForScout(await scoutOf(win)).follow)

  // 4) Readable same-origin frame: read in place exactly as before (fields come from inside it)
  await settle(win, `${o.portal}/readable`)
  const readable = await snapshotOf(win, `${o.portal}/readable`)
  assert.ok(readable.fields.some((f) => /your answer/i.test(f.label)), 'field inside the same-origin frame is extracted')
  assert.ok(/boiling point/.test(readable.documentText), 'frame text reaches the document text')
  assert.equal(readable.embeddedFrames?.frames[0]?.readable, true)
  assert.ok(!decideEmbeddedToolForSnapshot(readable).follow, 'readable frame is not followed')
}

/** Following through the real transport functions, driven by the dev mock browser (one window). */
async function runFollowTests(o: Origins): Promise<void> {
  if (process.platform !== 'darwin') return // transport helpers are macOS-only
  const prev = { mb: process.env.MOCK_BROWSER, hl: process.env.MOCK_BROWSER_HEADLESS }
  process.env.MOCK_BROWSER = '1'
  process.env.MOCK_BROWSER_HEADLESS = '1'
  const signal = new AbortController().signal
  const waitForTool = async (): Promise<string> => {
    const deadline = Date.now() + 6000
    let url = ''
    while (Date.now() < deadline) {
      url = mockBrowser.getTarget()?.url || ''
      if (url.startsWith(o.tool)) break
      await new Promise((r) => setTimeout(r, 100))
    }
    return url
  }
  try {
    // Sweep: the shell is scouted through the tool → the tool's assignment list with due dates
    const shellTab = await mockBrowser.navigate(`${o.portal}/shell`, signal)
    assert.ok(shellTab)
    await new Promise((r) => setTimeout(r, 600))
    const cap = await captureExternalPortalScout(shellTab)
    assert.ok(cap, 'shell scouted')
    const via = await scoutThroughEmbeddedTool(cap!, signal, new Set())
    assert.ok(via, 'sweep opened the embedded tool')
    assert.ok(via!.scout.url.startsWith(`${o.tool}/course-home`), `scouted the tool page (${via!.scout.url})`)
    assert.match(via!.scout.pageText, /Unit 4 Problem Set/)
    assert.match(via!.scout.pageText, /Dec 12, 2030/)
    assert.ok(via!.scout.links.some((l) => /Unit 4 Problem Set/.test(l.text)), 'assignment link reaches item extraction')

    // Task run: a shell task page continues on the tool's own page
    const taskTab = await mockBrowser.navigate(`${o.portal}/shell`, signal)
    await new Promise((r) => setTimeout(r, 600))
    const snap = await recaptureBrowserDomSnapshot(taskTab!)
    assert.ok(snap && snap.fields.length === 0, 'shell has nothing to fill on its own')
    const followed = new Set<string>()
    const viaTask = await followEmbeddedToolFromSnapshot(snap!, taskTab!, signal, followed)
    assert.ok(viaTask, 'task run opened the embedded tool')
    assert.ok((await waitForTool()).startsWith(`${o.tool}/course-home`), 'tool page reached after the launch')
    assert.equal(followed.size, 1)
    // The same launch is never followed twice in one task (no loops)
    const again = await followEmbeddedToolFromSnapshot(snap!, taskTab!, signal, followed)
    assert.equal(again, null)
  } finally {
    mockBrowser.dispose()
    if (prev.mb === undefined) delete process.env.MOCK_BROWSER
    else process.env.MOCK_BROWSER = prev.mb
    if (prev.hl === undefined) delete process.env.MOCK_BROWSER_HEADLESS
    else process.env.MOCK_BROWSER_HEADLESS = prev.hl
  }
}

export const suite: TestSuite = {
  name: 'Embedded external tools (LTI frames in shadow roots: detect, follow; ads & readable frames untouched)',
  run: async (ctx) => {
    runDecisionTests()
    const o = await startOrigins()
    try {
      await runDomTests(ctx.newWindow, o)
      await runFollowTests(o)
    } finally {
      await o.close()
    }
  }
}
