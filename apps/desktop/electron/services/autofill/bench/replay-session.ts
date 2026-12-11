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

function ensureSession(): Electron.Session {
  const ses = session.fromPartition(PARTITION)
  if (ready) return ses
  const answer = (req: Request): Response => {
    const html = serving.get(normalizeCaptureUrl(req.url))
    return html != null
      ? new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8' } })
      : new Response('', { status: 404 })
  }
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
