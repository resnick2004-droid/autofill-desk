/**
 * Page pop-ups that freeze a tab ("Leave site?", alert/confirm). Live 2026-12-10: reloading a
 * discussion tab that held an unposted draft froze it behind "Leave site?" and every script timed
 * out. Guard: text the app wrote is marked; a tab still holding it is never navigated away (a new
 * tab is used instead); a frozen tab is detected and reported, never answered for the student.
 * Synthetic pages in a hidden window — zero network/API use.
 */
import assert from 'node:assert/strict'
import type { BrowserWindow } from 'electron'
import { buildExtractorScript } from '../../electron/services/autofill/browser/dom-extractor'
import { buildSingleFieldAsyncScript } from '../../electron/services/autofill/browser/dom-writer'
import {
  buildUnsavedAppWorkScript,
  classifyFrozenTab,
  clearFrozenTab,
  frozenTabTitle,
  isScriptTimeout,
  markTabFrozen,
  PageDialogBlockedError,
  pageDialogMessage,
  tabKey
} from '../../electron/services/autofill/browser/page-dialog'
import type { DomPageSnapshot } from '../../electron/services/autofill/browser/types'
import type { TestSuite } from './suites'

const INSTANT = { speed: 'instant' as const, showGlow: false, scrollToField: false, accent: 'blue' as const }

function pureCases(): void {
  // Two probes after a timeout: browser answers a property query but not a one-line script → pop-up
  assert.equal(classifyFrozenTab({ propertyAnswered: true, scriptAnswered: false }), 'dialog')
  assert.equal(classifyFrozenTab({ propertyAnswered: true, scriptAnswered: true }), 'not-dialog', 'a slow script is not a pop-up')
  assert.equal(classifyFrozenTab({ propertyAnswered: false, scriptAnswered: false }), 'not-dialog', 'browser itself not answering')

  const killed = Object.assign(new Error('Command failed: osascript'), { killed: true, signal: 'SIGTERM' })
  assert.equal(isScriptTimeout(killed), true)
  assert.equal(isScriptTimeout(new Error('execution error: AppleEvent timed out. (-1712)')), true)
  assert.equal(isScriptTimeout(new Error("Can't get window id 5")), false)

  // Frozen tabs fail fast for 30 s, then are probed again
  const key = tabKey({ appName: 'Google Chrome', windowId: '1', tabId: '42' })
  markTabFrozen(key, 'Week 9 Discussion', 1_000)
  assert.equal(frozenTabTitle(key, 2_000), 'Week 9 Discussion')
  assert.equal(frozenTabTitle(key, 40_000), null, 'expires')
  markTabFrozen(key, 'Week 9 Discussion', 1_000)
  clearFrozenTab(key)
  assert.equal(frozenTabTitle(key, 2_000), null)

  // The student is told what to click; the app never answers the pop-up
  const msg = pageDialogMessage('Week 9: What Surprised You? (Discussion Post) - BIOL 210')
  assert.match(msg, /pop-up/)
  assert.match(msg, /Click Leave or Cancel there yourself/)
  assert.match(msg, /never answers these for you/)
  const err = new PageDialogBlockedError('Quiz 3')
  assert.ok(err instanceof Error && err.message.includes('"Quiz 3"'))
}

async function unsavedWorkCases(win: BrowserWindow): Promise<void> {
  const html = `<!doctype html><html><body><main>
    <h1>Week 9: What surprised you?</h1>
    <label for="subj">Subject</label><input id="subj" type="text">
    <label for="mine">Your notes</label><input id="mine" type="text" value="">
    <div id="host"></div>
    <script>
      // Rich editor inside a shadow root, like many LMS editors
      var root = document.getElementById('host').attachShadow({ mode: 'open' });
      root.innerHTML = '<label id="bl">Message body</label><div role="textbox" aria-labelledby="bl" contenteditable="true" style="min-height:40px"></div>';
    </script>
  </main></body></html>`
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html))
  const count = async (): Promise<number> => Number(await win.webContents.executeJavaScript(buildUnsavedAppWorkScript()))
  assert.equal(await count(), 0, 'fresh page: nothing unsaved by the app')

  // The student's own typing is not the app's work (the guard can't speak for it — detection covers pop-ups)
  await win.webContents.executeJavaScript("document.getElementById('mine').value = 'my own idea'; 'ok'")
  assert.equal(await count(), 0, "student's own text is not counted as app work")

  const snap = JSON.parse(await win.webContents.executeJavaScript(buildExtractorScript())) as DomPageSnapshot
  const subject = snap.fields.find((f) => /subject/i.test(f.label))
  const body = snap.fields.find((f) => f.kind === 'contenteditable')
  assert.ok(subject && body, `fields found: ${snap.fields.map((f) => `${f.kind}:${f.label}`).join(', ')}`)
  for (const [id, value] of [
    [subject!.id, 'Coral bleaching surprised me'],
    [body!.id, 'The Week 8 lecture showed…\n\nSecond paragraph.']
  ] as const) {
    const res = JSON.parse(await win.webContents.executeJavaScript(buildSingleFieldAsyncScript({ id, action: 'fill', value }, INSTANT)))
    assert.ok(res.ok, `filled ${id}`)
  }
  assert.equal(await count(), 2, 'subject + shadow-root body written by the app and not sent')

  // Cleared by the student (or sent and reset by the page) → nothing left to protect
  await win.webContents.executeJavaScript(
    "document.getElementById('subj').value=''; document.getElementById('host').shadowRoot.querySelector('[contenteditable]').textContent=''; 'ok'"
  )
  assert.equal(await count(), 0)
}

export const suite: TestSuite = {
  name: 'Page pop-up guard (frozen tabs detected & reported; app-filled tabs never navigated away)',
  run: async (ctx) => {
    pureCases()
    const win = ctx.newWindow()
    ctx.step?.('unsavedWorkCases')
    await unsavedWorkCases(win)
  }
}
