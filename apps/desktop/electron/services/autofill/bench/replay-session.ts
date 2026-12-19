/**
 * Electron plumbing for offline grounding replay (bench/course-capture.ts): an in-memory session
 * whose http(s) requests are answered only from the capture (404 otherwise) and whose other schemes
 * (ws, ftp, …) are refused, plus hidden windows on it. Nothing a replayed page asks for reaches the
 * network, and the app's own session is untouched.
 */
import { BrowserWindow, session } from 'electron'
import { normalizeCaptureUrl, type ReplayWindow } from './course-capture'

const PARTITION = 'af-grounding-replay' // no "persist:" → memory only
const serving = new Map<string, string>()
let ready = false
// eval seam (docs/quality/process.md §0): the eval runner counts requests a replayed page tries to send
let writeObserver: ((method: string, url: string) => void) | null = null

/** Observes non-GET/HEAD requests made by replayed pages (they are refused either way). */
export function setReplayWriteObserver(fn: ((method: string, url: string) => void) | null): void {
  writeObserver = fn
}

/**
 * The replay session's answer to one request. Outside an eval run (no write observer) every request
 * is answered exactly as before the eval seam existed: the saved page for its address, else 404,
 * whatever the method. With an observer (eval run), a request other than GET/HEAD is reported and
 * refused with 405 instead.
 */
export function answerReplayRequest(
  req: Request,
  pages: ReadonlyMap<string, string>,
  observer: ((method: string, url: string) => void) | null
): Response {
  if (observer && req.method !== 'GET' && req.method !== 'HEAD') {
    try {
      observer(req.method, req.url)
    } catch {
      // observer only
    }
    return new Response('', { status: 405 })
  }
  const html = pages.get(normalizeCaptureUrl(req.url))
  return html != null
    ? new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8' } })
    : new Response('', { status: 404 })
}

function ensureSession(): Electron.Session {
  const ses = session.fromPartition(PARTITION)
  if (ready) return ses
  const answer = (req: Request): Response => answerReplayRequest(req, serving, writeObserver)
  for (const scheme of ['https', 'http']) {
    if (!ses.protocol.isProtocolHandled(scheme)) ses.protocol.handle(scheme, answer)
  }
  ses.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !/^(https?|data|blob|about|devtools):/i.test(d.url) }))
  ready = true
  return ses
}

export function setReplayServing(url: string, html: string | null): void {
  const k = normalizeCaptureUrl(url)
  if (html == null) serving.delete(k)
  else serving.set(k, html)
}

export function clearReplayServing(): void {
  serving.clear()
}

export function makeReplayWindow(): ReplayWindow {
  const ses = ensureSession()
  const win = new BrowserWindow({
    show: false,
    width: 1280,
    height: 900,
    webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false }
  })
  return {
    load: (url) => win.loadURL(url),
    run: (js) => win.webContents.executeJavaScript(js, true),
    destroy: () => {
      if (!win.isDestroyed()) win.destroy()
    }
  }
}
