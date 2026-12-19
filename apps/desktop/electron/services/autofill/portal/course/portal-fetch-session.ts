/**
 * `PortalFetch` over the app browser's own session (portal/course/course-source.ts): a course connector's
 * read-only GET with the student's sign-in, and no tab (roadmap A4; decision 2026-12-12 — every
 * connector address and course file answered through the session, a 142 MB deck included).
 *
 * Same results, size guard and time-out as the tab version (portal/course/portal-fetch-tab.ts). Read-only by
 * construction: the only operation is `get`, the request is built here with method GET and nothing
 * else — there is no parameter through which a method, a body or a header could be passed. Only web
 * addresses are fetched; with `origin` set, only that site's. Not wired into the connectors yet.
 */
import { getOwnedPortalSession } from '../../browser/transport-owned'
import { isEvalMode } from '../../eval/eval-mode'
import { redactUrlForTrace } from '../../flight-recorder'
import type { PortalFetch, PortalFetchResult } from './course-source'

/** The one request shape this module ever sends. */
export interface SessionGetInit {
  readonly method: 'GET'
  readonly redirect: 'follow'
  readonly credentials: 'include'
  readonly signal: AbortSignal
}

/** Performs a request through the session (`session.fetch` of the app browser's session by default). */
export type SessionFetcher = (url: string, init: SessionGetInit) => Promise<Response>

export interface SessionPortalFetchOptions {
  /** Largest body accepted. Default 96 MB (as the tab version). */
  maxBytes?: number
  /** How long one request may take. Default 180 s (as the tab version). */
  timeoutMs?: number
  /** Only addresses on this origin (e.g. the portal's) are fetched; any web address when unset. */
  origin?: string
  /** Replaces the session (tests). */
  fetch?: SessionFetcher
  /** Log lines: addresses only through redactUrlForTrace(), never a query or body text. */
  onLog?: (level: 'info' | 'warn', msg: string) => void
}

function defaultFetcher(): SessionFetcher {
  return (url, init) => getOwnedPortalSession().fetch(url, { ...init })
}

function fail(status: number, error: string, mime = '', finalUrl?: string): PortalFetchResult {
  return { ok: false, status, mime, bytes: null, error, ...(finalUrl ? { finalUrl } : {}) }
}

/** The type as the tab version reports it: no parameters, lower case. Pure. */
export function mimeOf(contentType: string | null): string {
  return (contentType || '').split(';')[0].trim().toLowerCase()
}

/** The final address without its query, as the tab version reports it. Pure. */
export function finalAddress(url: string): string {
  return (url || '').split('?')[0]
}

export function createSessionPortalFetch(opts: SessionPortalFetchOptions = {}): PortalFetch {
  const maxBytes = opts.maxBytes ?? 96 * 1024 * 1024
  const timeoutMs = opts.timeoutMs ?? 180_000
  const fetcher = opts.fetch ?? defaultFetcher()
  let origin = ''
  if (opts.origin) {
    try {
      origin = new URL(opts.origin).origin
    } catch {
      origin = 'invalid'
    }
  }
  const log = (level: 'info' | 'warn', msg: string): void => {
    try {
      opts.onLog?.(level, msg)
    } catch {
      // logging only
    }
  }

  return {
    async get(url: string, signal: AbortSignal): Promise<PortalFetchResult> {
      if (signal.aborted) return fail(0, 'stopped')
      // eval seam (docs/quality/process.md §0): an offline eval run never reaches a real session
      if (!opts.fetch && isEvalMode()) return fail(0, 'disabled during an offline eval run')
      let u: URL
      try {
        u = new URL(url)
      } catch {
        return fail(0, 'unsupported address')
      }
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return fail(0, 'unsupported address')
      if (origin && u.origin !== origin) return fail(0, 'other site')

      const ctl = new AbortController()
      let timedOut = false
      const timer = setTimeout(() => {
        timedOut = true
        ctl.abort()
      }, timeoutMs)
      const onAbort = (): void => ctl.abort()
      signal.addEventListener('abort', onAbort, { once: true })
      const stopped = (): PortalFetchResult => fail(0, timedOut ? 'timed out' : 'stopped')
      try {
        const init: SessionGetInit = Object.freeze({
          method: 'GET',
          redirect: 'follow',
          credentials: 'include',
          signal: ctl.signal
        })
        let res: Response
        try {
          res = await fetcher(u.href, init)
        } catch (err) {
          if (ctl.signal.aborted) return stopped()
          const msg = err instanceof Error ? err.message.slice(0, 120) : String(err).slice(0, 120)
          log('warn', `[SessionFetch] ${redactUrlForTrace(u.href)} failed: ${msg}`)
          return fail(0, msg)
        }
        const status = res.status
        const mime = mimeOf(res.headers.get('content-type'))
        const fu = finalAddress(res.url || u.href)
        const declared = parseInt(res.headers.get('content-length') || '0', 10)
        if (declared > maxBytes) {
          ctl.abort()
          log('warn', `[SessionFetch] ${redactUrlForTrace(u.href)} refused: ${declared} bytes is over the limit`)
          return fail(status, 'too large', mime, fu || undefined)
        }

        // Read the body with the cap enforced as it arrives
        const parts: Buffer[] = []
        let n = 0
        if (res.body) {
          const reader = res.body.getReader()
          for (;;) {
            let chunk: ReadableStreamReadResult<Uint8Array>
            try {
              chunk = await reader.read()
            } catch (err) {
              if (ctl.signal.aborted) return stopped()
              return fail(status, err instanceof Error ? err.message.slice(0, 120) : 'the body did not arrive', mime, fu || undefined)
            }
            if (chunk.done) break
            n += chunk.value.byteLength
            if (n > maxBytes) {
              ctl.abort()
              void reader.cancel().catch(() => undefined)
              log('warn', `[SessionFetch] ${redactUrlForTrace(u.href)} refused: over the size limit`)
              return fail(status, 'too large', mime, fu || undefined)
            }
            parts.push(Buffer.from(chunk.value.buffer, chunk.value.byteOffset, chunk.value.byteLength))
          }
        }
        if (ctl.signal.aborted) return stopped()
        const bytes = Buffer.concat(parts, n)
        return { ok: status >= 200 && status < 300, status, mime, bytes, ...(fu ? { finalUrl: fu } : {}) }
      } finally {
        clearTimeout(timer)
        signal.removeEventListener('abort', onAbort)
      }
    }
  }
}
