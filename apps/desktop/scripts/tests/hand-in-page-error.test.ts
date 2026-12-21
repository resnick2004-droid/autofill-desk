/**
 * The error a page shows after Submit for me (first-week rehearsal on the practice Canvas: a
 * discussion's editor showed "Something went wrong…" and the task still said Completed). The page
 * script that reads it (page-scripts/src/submit/page-error.ts, run as `readBrowserPageError` does)
 * on invented pages shaped like the portals' own banners, in English and Spanish: an error the
 * student can see and the page announces counts; a success, a warning, a message the student cannot
 * see (a closed banner, an error box the page keeps hidden) and red text the page does not announce
 * do not. What the run then reports is owned
 * by hand-in-check.test.ts.
 *
 * Zero network/API use: every page is a data: address in a hidden window.
 */
import assert from 'node:assert/strict'
import type { BrowserWindow } from 'electron'
import { PAGE_PAGE_ERRORS } from '../../electron/services/autofill/browser/page-bundle.generated'
import { pageScriptCall } from '../../electron/services/autofill/browser/page-script-call'
import type { TestSuite } from './suites'

const CANVAS_WORDS = 'Something went wrong. Check your connection, reload the page, and try again.'
/**
 * The error alert as the practice Canvas draws it above its discussion editor (read from the live page):
 * a white box with a 2px red border, a red icon block, then the words, which the page announces from
 * an off-screen region (`#flash_screenreader_holder`, role alert). Canvas closes both after 10 s.
 */
const canvasBanner = (words: string, shown = true): string => `
  <div class="screenreader-only" role="alert" aria-live="assertive" style="position:absolute;left:-10000px;width:1px;height:1px;overflow:hidden">${words}</div>
  <div class="css-61l90z-view-alert" style="display:${shown ? 'flex' : 'none'};border:2px solid rgb(230, 36, 41);background:#fff;margin:8px 0">
    <div style="background:rgb(230, 36, 41);width:40px;min-height:40px"><svg width="20" height="20" style="fill:#fff"><circle cx="10" cy="10" r="8"/></svg></div>
    <div style="padding:12px;color:#2d3b45">${words}</div>
  </div>`
const editor = '<div><textarea style="width:400px;height:120px">My reply</textarea></div><button>Cancel</button><button>Reply</button>'

async function errorsOn(win: BrowserWindow, body: string): Promise<string[]> {
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(`<!DOCTYPE html><html><body><main><h1>Week 2 Discussion</h1>${body}</main></body></html>`))
  return (JSON.parse(String(await win.webContents.executeJavaScript(pageScriptCall(PAGE_PAGE_ERRORS)))) as { messages: string[] }).messages
}

export const suite: TestSuite = {
  name: 'Hand-in page error: an error banner the page shows and announces is read after Submit for me, by structure and colour, in any language; successes, warnings and unannounced red text are not',
  async run(ctx) {
    const win = ctx.newWindow()

    // The rehearsal's page: the banner is shown and its words are announced elsewhere
    assert.deepEqual(await errorsOn(win, canvasBanner(CANVAS_WORDS) + editor), [CANVAS_WORDS])
    // The same banner once closed: its box hidden while the announcement stays in the page, so nothing the student sees
    assert.deepEqual(await errorsOn(win, canvasBanner(CANVAS_WORDS, false) + editor), [])
    // An error box a portal keeps hidden in the page until it needs it
    assert.deepEqual(await errorsOn(win, `<div class="alert alert-danger" role="alert" hidden>No se pudo enviar la entrega.</div>${editor}`), [])

    // A portal's own alert box named as an error by its class, in Spanish, with no colour of its own
    const es = 'No se pudo enviar la entrega. Inténtalo de nuevo.'
    assert.deepEqual(await errorsOn(win, `<div class="alert alert-danger" role="alert">${es}</div>${editor}`), [es])
    // A web component's critical alert: the variant on the host, the live region inside its shadow root around a slot
    assert.deepEqual(
      await errorsOn(
        win,
        `<x-alert type="critical">La entrega no se pudo guardar.</x-alert>
         <script>customElements.define('x-alert', class extends HTMLElement { constructor() { super(); this.attachShadow({ mode: 'open' }).innerHTML = '<style>:host{display:block}</style><div role="alert" style="padding:8px"><slot></slot></div>' } })</script>`
      ),
      ['La entrega no se pudo guardar.']
    )

    // Not errors: a success and a warning announced the same assertive way (Moodle announces both with role=alert)
    assert.deepEqual(await errorsOn(win, `<div class="alert alert-success" role="alert" style="background:#d4edda;color:#155724;border:1px solid #c3e6cb;padding:12px">Changes saved</div>`), [])
    assert.deepEqual(await errorsOn(win, `<div class="alert alert-warning" role="alert" style="background:#fff3cd;color:#856404;border:1px solid #ffeeba;padding:12px">This assignment is late.</div>`), [])
    // Red text the page does not announce (a due date shown in red) is no message
    assert.deepEqual(await errorsOn(win, `<p style="color:rgb(200, 0, 0)">Overdue: was due Dec 14</p>${editor}`), [])

    win.destroy()
  }
}
