/**
 * `PortalFetch` over a browser tab (portal/course/course-source.ts): the student's signed-in tab as a
 * read-only HTTP client for the course connectors.
 *
 * Why not one script per request like `buildBrowserAttachmentFetchScript`: a course reading can be
 * tens of megabytes (scanned PDFs), a script's result travels through one `osascript` call (32 MB,
 * 15 s), and a synchronous request freezes the tab while it downloads. So a request is three kinds
 * of short script, each a single expression returning a string:
 *   start  — begins a GET with the page's own `fetch` and returns at once;
 *   status — says whether it finished, with status, type and size;
 *   chunk  — returns one slice of the bytes as base64 (several calls for a large file);
 * and a last one that forgets the bytes. The page only ever issues a GET to its own origin; there is
 * no parameter through which a method, a body or a header could be passed.
 */
import type { PortalFetch, PortalFetchResult } from './course-source'

/** Runs a single-expression script in a tab on the portal's site and returns its string result. */
export type TabScriptRunner = (js: string) => Promise<string>

export interface TabPortalFetchOptions {
  /** Largest body accepted. Default 96 MB. */
  maxBytes?: number
  /** Raw bytes per chunk call; a multiple of 3 so the base64 pieces join cleanly. Default 3 MB. */
  chunkBytes?: number
  /** How long one request may take. Default 180 s. */
  timeoutMs?: number
  pollMs?: number
  wait?: (ms: number) => Promise<void>
}

const STORE = '__afPortalFetch'
let nextKey = 0

export function buildStartScript(url: string, key: string, maxBytes: number): string {
  return `(function(){try{
var u=new URL(${JSON.stringify(url)},location.href);
if(u.protocol!=='http:'&&u.protocol!=='https:')return JSON.stringify({e:'unsupported address'});
if(u.origin!==location.origin)return JSON.stringify({e:'other site'});
var S=window.${STORE}||(window.${STORE}={});var k=${JSON.stringify(key)};
S[k]={done:false};
fetch(u.href,{method:'GET',credentials:'include',redirect:'follow',cache:'no-store'}).then(function(r){
if(!(k in S))return;
var st=r.status,ct=(r.headers.get('content-type')||'').split(';')[0].trim().toLowerCase(),fu=(r.url||u.href).split('?')[0];
var len=parseInt(r.headers.get('content-length')||'0',10);
if(len>${maxBytes}){S[k]={done:true,s:st,ct:ct,u:fu,e:'too large',n:len};return}
return r.arrayBuffer().then(function(b){
if(!(k in S))return;
if(b.byteLength>${maxBytes}){S[k]={done:true,s:st,ct:ct,u:fu,e:'too large',n:b.byteLength};return}
S[k]={done:true,s:st,ct:ct,u:fu,n:b.byteLength,b:new Uint8Array(b)}})
}).catch(function(err){if(!(k in S))return;S[k]={done:true,s:0,e:String(err&&err.message?err.message:err).slice(0,120)}});
return JSON.stringify({started:true})
}catch(err){return JSON.stringify({e:String(err&&err.message?err.message:err).slice(0,120)})}})()`
}

export function buildStatusScript(key: string): string {
  return `(function(){try{var S=window.${STORE}||{};var r=S[${JSON.stringify(key)}];
if(!r)return JSON.stringify({gone:true});
return JSON.stringify({done:!!r.done,s:r.s||0,ct:r.ct||'',u:r.u||'',n:r.n||0,e:r.e||''})
}catch(err){return JSON.stringify({gone:true})}})()`
}

export function buildChunkScript(key: string, offset: number, size: number): string {
  return `(function(){try{var S=window.${STORE}||{};var r=S[${JSON.stringify(key)}];
if(!r||!r.b)return '';
var a=r.b.subarray(${offset},${offset + size}),out=[],C=0x8000;
for(var i=0;i<a.length;i+=C)out.push(String.fromCharCode.apply(null,a.subarray(i,i+C)));
return btoa(out.join(''))
}catch(err){return ''}})()`
}

export function buildForgetScript(key: string): string {
  return `(function(){try{if(window.${STORE})delete window.${STORE}[${JSON.stringify(key)}]}catch(e){}return 'ok'})()`
}

function parse<T>(raw: string): T | null {
  try {
    return JSON.parse(raw) as T
  } catch {
    return null
  }
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

export function createTabPortalFetch(run: TabScriptRunner, opts: TabPortalFetchOptions = {}): PortalFetch {
  const maxBytes = opts.maxBytes ?? 96 * 1024 * 1024
  const chunkBytes = Math.max(3, Math.floor((opts.chunkBytes ?? 3 * 1024 * 1024) / 3) * 3)
  const timeoutMs = opts.timeoutMs ?? 180_000
  const pollMs = opts.pollMs ?? 250
  const wait = opts.wait ?? sleep

  const fail = (status: number, error: string, mime = '', finalUrl?: string): PortalFetchResult => ({
    ok: false,
    status,
    mime,
    bytes: null,
    error,
    ...(finalUrl ? { finalUrl } : {})
  })

  return {
    async get(url: string, signal: AbortSignal): Promise<PortalFetchResult> {
      if (signal.aborted) return fail(0, 'stopped')
      const key = `r${Date.now().toString(36)}-${nextKey++}`
      const forget = (): void => {
        void run(buildForgetScript(key)).catch(() => undefined)
      }
      try {
        const started = parse<{ started?: boolean; e?: string }>(await run(buildStartScript(url, key, maxBytes)))
        if (!started?.started) return fail(0, started?.e || 'could not start the request')

        const deadline = Date.now() + timeoutMs
        let st: { done?: boolean; gone?: boolean; s: number; ct: string; u: string; n: number; e: string } | null = null
        for (;;) {
          if (signal.aborted) {
            forget()
            return fail(0, 'stopped')
          }
          st = parse(await run(buildStatusScript(key)))
          // The page was replaced under the request (a redirect to a sign-in page, a reload)
          if (!st || st.gone) return fail(0, 'the page changed while reading')
          if (st.done) break
          if (Date.now() > deadline) {
            forget()
            return fail(0, 'timed out')
          }
          await wait(pollMs)
        }
        if (st.e) {
          forget()
          return fail(st.s, st.e, st.ct, st.u || undefined)
        }

        const parts: Buffer[] = []
        for (let off = 0; off < st.n; off += chunkBytes) {
          if (signal.aborted) {
            forget()
            return fail(0, 'stopped')
          }
          const b64 = await run(buildChunkScript(key, off, chunkBytes))
          const want = Math.min(chunkBytes, st.n - off)
          const buf = Buffer.from(b64, 'base64')
          if (buf.length !== want) {
            forget()
            return fail(st.s, 'the bytes did not arrive whole', st.ct, st.u || undefined)
          }
          parts.push(buf)
        }
        forget()
        const bytes = Buffer.concat(parts)
        return {
          ok: st.s >= 200 && st.s < 300,
          status: st.s,
          mime: st.ct,
          bytes,
          ...(st.u ? { finalUrl: st.u } : {})
        }
      } catch (err) {
        forget()
        return fail(0, err instanceof Error ? err.message.slice(0, 120) : String(err).slice(0, 120))
      }
    }
  }
}
