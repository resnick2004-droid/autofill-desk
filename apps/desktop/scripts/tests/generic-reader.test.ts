/**
 * The generic page reader names no site (plan task B8). One section per root cause that was taken
 * out of the generic path; each runs the app's own page scripts or helpers on invented pages whose
 * markup belongs to no real product (and, where words were involved, in a second language), and
 * checks that the shapes the old site-specific pieces served still read the same.
 *
 * Zero network/API use: every page is a data: address in a hidden window.
 */
import assert from 'node:assert/strict'
import type { BrowserWindow } from 'electron'
import { PAGE_MATERIAL_PAGE } from '../../electron/services/autofill/browser/page-bundle.generated'
import { pageScriptCall } from '../../electron/services/autofill/browser/page-script-call'
import { isSharedDocumentLink, SHARED_DOCUMENT_LINK_SOURCES } from '../../electron/services/autofill/portal/course/connectors/shared-documents'
import { buildMaterialPageExtractorScript } from '../../electron/services/autofill/portal/fallback/reactive-grounding'
import type { SuiteContext, TestSuite } from './suites'

async function load(win: BrowserWindow, html: string): Promise<void> {
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html))
}

async function run<T>(win: BrowserWindow, code: string): Promise<T> {
  return JSON.parse(String(await win.webContents.executeJavaScript(code))) as T
}

// ── 1. The material page's own content: landmarks, never a product's class names ─────────────────

interface MaterialPageRead {
  bodyText: string
  docLinks: Array<{ text: string; href: string; share: boolean; labelled: boolean }>
}

async function materialContent(ctx: SuiteContext): Promise<void> {
  const win = ctx.newWindow()
  const read = async (html: string): Promise<MaterialPageRead> => {
    await load(win, html)
    return run<MaterialPageRead>(win, buildMaterialPageExtractorScript())
  }
  const MENU = '<nav><a href="https://school.example/x">Course menu entry</a></nav>'
  // A landmark wins, whatever the content block inside it is called (both shapes the old product
  // selectors served: the content block inside the page's main landmark)
  for (const inner of ['<div class="user_content">', '<div class="d2l-htmlblock">', '<section class="leccion-cuerpo">']) {
    const r = await read(`<!DOCTYPE html><html><body>${MENU}<div role="main">${inner}<p>Lectura de la semana cinco.</p></div></div></body></html>`)
    assert.equal(r.bodyText, 'Lectura de la semana cinco.', `the main landmark's text, not the menu (${inner})`)
  }
  const m = await read(`<!DOCTYPE html><html><body>${MENU}<main><p>Week five reading.</p></main></body></html>`)
  assert.equal(m.bodyText, 'Week five reading.')
  // No landmark: the conventional container, else the whole page (a block named by one product no longer counts)
  const c = await read(`<!DOCTYPE html><html><body>${MENU}<div id="content"><p>Contenido</p></div></body></html>`)
  assert.equal(c.bodyText, 'Contenido')
  const b = await read(`<!DOCTYPE html><html><body>${MENU}<div class="d2l-htmlblock"><p>Inhalt der Woche</p></div></body></html>`)
  assert.ok(/Course menu entry/.test(b.bodyText) && /Inhalt der Woche/.test(b.bodyText), 'no landmark: the whole page is read')
  win.destroy()
}

// ── 2. Cloud-document share links: the connectors' knowledge, passed to the page as data ─────────

/** The pattern the generic modules and the page script carried before B8, kept here as the reference. */
const OLD_SHARE_HOST = /^https:\/\/(?:docs\.google\.com\/(?:document|presentation)|drive\.google\.com\/(?:file|open)|(?:www\.)?dropbox\.com\/(?:s|scl\/fi)\/)/i

async function sharedDocuments(ctx: SuiteContext): Promise<void> {
  // The connector decides exactly as the old pattern did
  const addresses = [
    'https://docs.google.com/document/d/1AbCdEfGhIjKlMnOp/edit',
    'https://DOCS.google.com/presentation/d/1AbCdEfGhIjKlMnOp/edit#slide=id.p',
    'https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOp/edit',
    'https://drive.google.com/file/d/1AbCdEfGhIjKlMnOp/view',
    'https://drive.google.com/open?id=1AbCdEfGhIjKlMnOp',
    'https://drive.google.com/drive/folders/1AbC',
    'https://www.dropbox.com/s/abc/f.docx?dl=0',
    'https://dropbox.com/scl/fi/abc/f.pdf',
    'https://www.dropbox.com/home',
    'http://docs.google.com/document/d/1AbCdEfGhIjKlMnOp/edit',
    'https://archivos.ejemplo.net/compartido/d/1AbCdEfGhIjKlMnOp',
    'https://lms.example.edu/content/view/4',
    'not an address'
  ]
  for (const a of addresses) assert.equal(isSharedDocumentLink(a), OLD_SHARE_HOST.test(a), `share link decision unchanged: ${a}`)
  assert.equal(SHARED_DOCUMENT_LINK_SOURCES.length, 3)

  // The page script names no service: it marks the links its arguments describe, on a page in Spanish
  const win = ctx.newWindow()
  const page = `<!DOCTYPE html><html><body><main><h1>Proyecto final</h1><p>Lean las indicaciones antes de empezar.</p>
<a href="https://docs.google.com/document/d/1AbCdEfGhIjKlMnOp/edit">Indicaciones del proyecto</a>
<a href="https://archivos.ejemplo.net/compartido/d/9ZyXwVuTsRqPoNm">Documento compartido</a>
<a href="https://ejemplo.net/otra-pagina">Otra página</a></main></body></html>`
  await load(win, page)
  const withConnectors = await run<MaterialPageRead>(win, buildMaterialPageExtractorScript())
  const shared = withConnectors.docLinks.filter((l) => l.share).map((l) => l.text)
  assert.deepEqual(shared, ['Indicaciones del proyecto'], 'the connectors\' services are share links; an unknown host is not')
  // An invented service given as data is honoured the same way (the script holds no list of its own)
  await load(win, page)
  const invented = await run<MaterialPageRead>(win, pageScriptCall(PAGE_MATERIAL_PAGE, { shareLinks: ['^https:\\/\\/archivos\\.ejemplo\\.net\\/compartido\\/'] }))
  assert.deepEqual(invented.docLinks.filter((l) => l.share).map((l) => l.text), ['Documento compartido'])
  // No patterns given: no link is a share link (a page script alone knows no service)
  await load(win, page)
  const none = await run<MaterialPageRead>(win, pageScriptCall(PAGE_MATERIAL_PAGE, {}))
  assert.equal(none.docLinks.filter((l) => l.share).length, 0)
  win.destroy()
}

export const suite: TestSuite = {
  name: 'Generic page reader names no site (B8): landmarks for the main content, share links from their connector',
  async run(ctx) {
    await materialContent(ctx)
    await sharedDocuments(ctx)
  }
}
