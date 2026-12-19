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
  buildOpenModalDialogScript,
  buildUnsavedAppWorkScript,
  classifyFrozenTab,
  clearFrozenTab,
  frozenTabTitle,
  isScriptTimeout,
  markTabFrozen,
  PageDialogBlockedError,
  pageDialogMessage,
  parseOpenModalDialog,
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

/**
 * A dialog the PAGE opens over itself (live on the local Canvas, 2026-12-12: the editor asked
 * whether to restore auto-saved text and the place to write sat behind it). Found by structure,
 * whatever it says and in any language; a closed dialog kept in the page, a side panel that is not
 * modal and a dialog nobody can see are not one. The app only reports it.
 */
async function modalDialogCases(win: BrowserWindow): Promise<void> {
  const page = (body: string): string => 'data:text/html;charset=utf-8,' + encodeURIComponent(`<!doctype html><html><body><main><h1>Semana 4</h1><textarea aria-label="Respuesta"></textarea></main>${body}</body></html>`)
  const probe = async (body: string, after?: string) => {
    await win.loadURL(page(body))
    if (after) await win.webContents.executeJavaScript(`${after}; 'ok'`)
    return parseOpenModalDialog(await win.webContents.executeJavaScript(buildOpenModalDialogScript()))
  }
  // The window the pages are judged in has a size (the pointer rule samples its edges)
  win.setContentSize(900, 700)

  assert.deepEqual(await probe(''), { open: false, label: '' }, 'no dialog')
  // Pages keep closed dialogs in the document
  assert.equal((await probe('<div role="dialog" aria-modal="true" style="display:none"><h2>Borrador</h2></div><dialog><h2>Cerrado</h2></dialog>')).open, false, 'closed dialogs')
  assert.equal((await probe('<div role="dialog" aria-modal="true" aria-hidden="true"><h2>Oculto</h2></div>')).open, false, 'hidden from assistive technology')
  // Not modal: a side panel with the dialog role, an open <dialog> shown beside the page
  assert.equal((await probe('<div role="dialog"><h2>Ayuda</h2><p>Panel</p></div>')).open, false, 'a dialog that does not declare itself modal')
  assert.equal((await probe('<dialog open><h2>Notas</h2></dialog>')).open, false, 'an open dialog that is not modal')

  // Declared modal, named by aria-labelledby — the words are never read to decide
  assert.deepEqual(
    await probe('<div role="dialog" aria-modal="true" aria-labelledby="t"><h2 id="t">¿Restaurar el contenido guardado?</h2><button>Sí</button><button>No</button></div>'),
    { open: true, label: '¿Restaurar el contenido guardado?' }
  )
  // The browser's own modal dialog, named by its first heading
  assert.deepEqual(await probe('<dialog id="d"><h2>Wiederherstellen?</h2><button>Ja</button></dialog>', "document.getElementById('d').showModal()"), { open: true, label: 'Wiederherstellen?' })
  // An alert dialog is modal unless it says it is not; aria-label names it
  assert.deepEqual(await probe('<div role="alertdialog" aria-label="Unsaved draft found"><p>Restore it?</p></div>'), { open: true, label: 'Unsaved draft found' })
  assert.equal((await probe('<div role="alertdialog" aria-modal="false"><p>Saved</p></div>')).open, false)
  // Inside a shadow root, like many portal editors
  const shadow = await probe(
    '<div id="host"></div>',
    `document.getElementById('host').attachShadow({ mode: 'open' }).innerHTML = '<div role="dialog" aria-modal="true"><h3>Restore</h3></div>'`
  )
  assert.deepEqual(shadow, { open: true, label: 'Restore' })
  // Modal without saying so (the local Canvas's restore dialog: role and a name, no aria-modal):
  // the page outside it is hidden from assistive technology…
  const outsideHidden = (attr: string): string =>
    `<div id="app" ${attr} style="width:100vw;height:100vh">Kursinhalt</div><span><span role="dialog" aria-label="Automatisch Gespeichertes wiederherstellen?"><button>Ja</button></span></span>`
  assert.deepEqual(await probe(outsideHidden('aria-hidden="true"')), { open: true, label: 'Automatisch Gespeichertes wiederherstellen?' })
  assert.equal((await probe(outsideHidden('inert'))).open, true, 'the page outside is inert')
  assert.equal((await probe(outsideHidden(''))).open, false, 'the page outside is in reach: a panel, not a modal dialog')
  // …or the page behind cannot be reached by the pointer: the dialog's backdrop covers the window
  assert.equal(
    (await probe('<div style="position:fixed;inset:0;background:rgba(0,0,0,.5)"><div role="dialog" aria-label="Restore?" style="margin:80px auto;width:300px;background:#fff"><button>OK</button></div></div>')).open,
    true,
    'a layer over the whole window that holds the dialog'
  )
  assert.equal(
    (await probe('<div style="position:fixed;inset:0;background:rgba(0,0,0,.5)"></div><div role="dialog" aria-label="Restore?" style="position:fixed;top:80px;left:80px;width:300px;background:#fff"><button>OK</button></div>')).open,
    true,
    'an empty backdrop beside the dialog'
  )
  assert.equal(
    (await probe('<div role="dialog" aria-label="Chat" style="position:fixed;right:0;bottom:0;width:260px;height:200px;background:#fff"><button>Send</button></div>')).open,
    false,
    'a corner panel leaves the page in reach'
  )
  // A small hidden thing beside the dialog (an icon) hides no page
  assert.equal((await probe('<div><svg aria-hidden="true" width="16" height="16"></svg><div role="dialog" aria-label="Tips"><p>…</p></div></div>')).open, false)

  // A long name is cut; no name is fine
  const long = await probe(`<div role="dialog" aria-modal="true" aria-label="${'x'.repeat(200)}"><p>…</p></div>`)
  assert.equal(long.open && long.label.length, 80)
  assert.deepEqual(await probe('<div role="dialog" aria-modal="true"><p>…</p><button>OK</button></div>'), { open: true, label: '' })

  // A reply that is not the script's JSON means "no dialog", never a throw
  assert.deepEqual(parseOpenModalDialog(undefined), { open: false, label: '' })
  assert.deepEqual(parseOpenModalDialog('{"open":"yes","label":3}'), { open: false, label: '' })
}

export const suite: TestSuite = {
  name: 'Page pop-up guard (frozen tabs detected & reported; app-filled tabs never navigated away)',
  run: async (ctx) => {
    pureCases()
    const win = ctx.newWindow()
    ctx.step?.('unsavedWorkCases')
    await unsavedWorkCases(win)
    ctx.step?.('modalDialogCases')
    await modalDialogCases(win)
  }
}
