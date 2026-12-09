import { createServer, type Server } from 'http'
import { app } from 'electron'
import type { PortalCompletionMode } from '@copilot/shared'
import type { AutoFillController } from './controller'

const DEV_HARNESS_PORT = 17923

/**
 * Dev-only loopback test harness (`127.0.0.1:17923`, ONLY enabled in unpacked electron-vite dev mode).
 * Lets automated test scripts inspect flight-recorder traces and trigger strictly scoped WebAssign
 * task runs inside the live Electron dev instance without manual clicking.
 */
export function startDevHarnessServer(autofill: AutoFillController): Server | null {
  if (app.isPackaged || !process.env.ELECTRON_RENDERER_URL) return null

  const server = createServer((req, res) => {
    const sendJson = (code: number, body: unknown): void => {
      res.writeHead(code, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(body, null, 2))
    }

    const urlPath = (req.url || '/').split('?')[0]

    if (req.method === 'GET' && urlPath === '/health') {
      const state = autofill.getState()
      const trace = autofill.getFlightTrace()
      return sendJson(200, {
        ok: true,
        status: state.status,
        running: state.running,
        missionStatus: state.mission?.status ?? null,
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

    if (req.method === 'GET' && urlPath === '/trace') {
      return sendJson(200, autofill.getFlightTrace())
    }

    if (req.method === 'POST' && urlPath === '/stop') {
      autofill.stopActiveRun()
      return sendJson(200, { ok: true, stopped: true })
    }

    if (req.method === 'POST' && urlPath === '/run-cengage') {
      let body = ''
      req.on('data', (chunk) => {
        body += String(chunk)
      })
      req.on('end', () => {
        let payload: { titleMatch?: string; mode?: PortalCompletionMode } = {}
        try {
          if (body.trim()) payload = JSON.parse(body)
        } catch {
          return sendJson(400, { ok: false, error: 'Invalid JSON body' })
        }
        const titleMatch = payload.titleMatch || 'CH11 H.W.'
        const mode: PortalCompletionMode = payload.mode || 'fill-and-submit'
        const prep = autofill.prepareScopedCengageTask(titleMatch, mode)
        if (!prep.ok) {
          return sendJson(400, prep)
        }
        void autofill.runMission()
        return sendJson(200, { ok: true, itemId: prep.itemId, title: prep.title })
      })
      return
    }

    sendJson(404, { ok: false, error: 'Not found' })
  })

  server.on('error', (err) => {
    console.warn('[DevHarness] Could not bind loopback harness:', err.message)
  })
  server.listen(DEV_HARNESS_PORT, '127.0.0.1', () => {
    console.log(`[DevHarness] Loopback test harness ready on http://127.0.0.1:${DEV_HARNESS_PORT}`)
  })
  return server
}
