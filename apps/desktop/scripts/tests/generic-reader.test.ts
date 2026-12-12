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

export const suite: TestSuite = {
  name: 'Generic page reader names no site (B8): landmarks for the main content',
  async run(ctx) {
    await materialContent(ctx)
  }
}
