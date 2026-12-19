/**
 * `PortalFetch` over a browser tab (electron/.../portal/course/portal-fetch-tab.ts): a GET to the
 * page's own origin with the page's own `fetch`, in four short scripts so a large file never
 * travels in one result and the tab never freezes while it downloads:
 *   start  — begins the GET and returns at once;
 *   status — says whether it finished, with status, type and size;
 *   chunk  — returns one slice of the bytes as base64;
 *   forget — drops the bytes.
 * Requests are kept on `window.__afPortalFetch` by key. There is no parameter through which a
 * method, a body or a header could be passed.
 */

interface FetchRecord {
  done: boolean
  s?: number
  ct?: string
  u?: string
  e?: string
  n?: number
  b?: Uint8Array
}

type Store = Record<string, FetchRecord>

const STORE = '__afPortalFetch'

export interface PortalFetchStartArgs {
  url: string
  key: string
  /** Largest body accepted (bytes) */
  maxBytes: number
}

export interface PortalFetchKeyArgs {
  key: string
}

export interface PortalFetchChunkArgs {
  key: string
  /** Byte offsets of the slice: [from, to) */
  from: number
  to: number
}

export function portalFetchStart(args: PortalFetchStartArgs): string {
  const w: any = window
  try {
    const u = new URL(args.url, location.href)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return JSON.stringify({ e: 'unsupported address' })
    if (u.origin !== location.origin) return JSON.stringify({ e: 'other site' })
    const S: Store = w[STORE] || (w[STORE] = {})
    const k = args.key
    const maxBytes = args.maxBytes
    S[k] = { done: false }
    fetch(u.href, { method: 'GET', credentials: 'include', redirect: 'follow', cache: 'no-store' })
      .then(function (r): Promise<void> | void {
        if (!(k in S)) return
        const st = r.status
        const ct = (r.headers.get('content-type') || '').split(';')[0].trim().toLowerCase()
        const fu = (r.url || u.href).split('?')[0]
        const len = parseInt(r.headers.get('content-length') || '0', 10)
        if (len > maxBytes) {
          S[k] = { done: true, s: st, ct: ct, u: fu, e: 'too large', n: len }
          return
        }
        return r.arrayBuffer().then(function (b) {
          if (!(k in S)) return
          if (b.byteLength > maxBytes) {
            S[k] = { done: true, s: st, ct: ct, u: fu, e: 'too large', n: b.byteLength }
            return
          }
          S[k] = { done: true, s: st, ct: ct, u: fu, n: b.byteLength, b: new Uint8Array(b) }
        })
      })
      .catch(function (err) {
        if (!(k in S)) return
        S[k] = { done: true, s: 0, e: String(err && err.message ? err.message : err).slice(0, 120) }
      })
    return JSON.stringify({ started: true })
  } catch (err: any) {
    return JSON.stringify({ e: String(err && err.message ? err.message : err).slice(0, 120) })
  }
}

export function portalFetchStatus(args: PortalFetchKeyArgs): string {
  const w: any = window
  try {
    const S: Store = w[STORE] || {}
    const r = S[args.key]
    if (!r) return JSON.stringify({ gone: true })
    return JSON.stringify({ done: !!r.done, s: r.s || 0, ct: r.ct || '', u: r.u || '', n: r.n || 0, e: r.e || '' })
  } catch (err) {
    return JSON.stringify({ gone: true })
  }
}

export function portalFetchChunk(args: PortalFetchChunkArgs): string {
  const w: any = window
  try {
    const S: Store = w[STORE] || {}
    const r = S[args.key]
    if (!r || !r.b) return ''
    const a = r.b.subarray(args.from, args.to)
    const out: string[] = []
    const C = 0x8000
    for (let i = 0; i < a.length; i += C) out.push(String.fromCharCode.apply(null, a.subarray(i, i + C) as unknown as number[]))
    return btoa(out.join(''))
  } catch (err) {
    return ''
  }
}

export function portalFetchForget(args: PortalFetchKeyArgs): string {
  const w: any = window
  try {
    if (w[STORE]) delete w[STORE][args.key]
  } catch (e) {}
  return 'ok'
}
