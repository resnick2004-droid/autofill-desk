/**
 * One same-origin attachment read through the signed-in tab (electron/.../portal/documents/
 * document-extractor.ts `buildBrowserAttachmentFetchScript`). Synchronous on purpose: AppleScript
 * `execute javascript` does not await a promise. A synchronous `XMLHttpRequest` GET with
 * `overrideMimeType('text/plain; charset=x-user-defined')` keeps the session's cookies and gives the
 * raw bytes; text types come back decoded, anything else as base64. Returns
 * `{ ok, mime, base64?, text?, byteLength?, finalUrl?, error? }`.
 */

export interface AttachmentFetchArgs {
  url: string
  /** Largest body accepted (bytes; the messages say 12 MB) */
  maxBytes: number
}

export function attachmentFetch(args: AttachmentFetchArgs): string {
  const maxBytes = args.maxBytes
  try {
    const target = new URL(args.url, window.location.href)
    if (target.protocol !== 'http:' && target.protocol !== 'https:') {
      return JSON.stringify({ ok: false, mime: '', error: 'Unsupported protocol' })
    }
    if (target.origin !== window.location.origin) {
      return JSON.stringify({ ok: false, mime: '', error: 'Cross-origin attachment skipped for sync XHR' })
    }
    const xhr = new XMLHttpRequest()
    xhr.open('GET', target.href, false)
    if (xhr.overrideMimeType) {
      xhr.overrideMimeType('text/plain; charset=x-user-defined')
    }
    xhr.send(null)
    if (xhr.status < 200 || xhr.status >= 300) {
      return JSON.stringify({ ok: false, mime: '', error: 'HTTP ' + xhr.status, finalUrl: xhr.responseURL || target.href })
    }
    const mime = (xhr.getResponseHeader('content-type') || '').split(';')[0].trim().toLowerCase()
    const contentLen = parseInt(xhr.getResponseHeader('content-length') || '0', 10)
    if (contentLen && contentLen > maxBytes) {
      return JSON.stringify({ ok: false, mime: mime, error: 'Attachment exceeds 12 MB cap', finalUrl: xhr.responseURL || target.href })
    }
    const raw = xhr.responseText || ''
    const len = raw.length
    if (len === 0) {
      return JSON.stringify({ ok: false, mime: mime, error: 'Empty response', finalUrl: xhr.responseURL || target.href })
    }
    if (len > maxBytes) {
      return JSON.stringify({ ok: false, mime: mime, error: 'Attachment exceeds 12 MB cap', byteLength: len, finalUrl: xhr.responseURL || target.href })
    }
    const b0 = raw.charCodeAt(0) & 0xff
    const b1 = len > 1 ? raw.charCodeAt(1) & 0xff : 0
    const b2 = len > 2 ? raw.charCodeAt(2) & 0xff : 0
    const b3 = len > 3 ? raw.charCodeAt(3) & 0xff : 0
    const isPdfMagic = b0 === 0x25 && b1 === 0x50 && b2 === 0x44 && b3 === 0x46
    const isZipMagic = b0 === 0x50 && b1 === 0x4b && (b2 === 0x03 || b2 === 0x05)
    const isTextMime = !isPdfMagic && !isZipMagic && /^(text\/|application\/(json|xml|xhtml\+xml))/.test(mime)
    if (isTextMime && typeof TextDecoder !== 'undefined') {
      const bytes = new Uint8Array(len)
      for (let k = 0; k < len; k++) {
        bytes[k] = raw.charCodeAt(k) & 0xff
      }
      const decoded = new TextDecoder('utf-8').decode(bytes)
      return JSON.stringify({
        ok: true,
        mime: mime || 'text/plain',
        text: decoded.slice(0, 400000),
        byteLength: len,
        finalUrl: xhr.responseURL || target.href
      })
    }
    const chunks: string[] = []
    const CHUNK = 0x8000
    for (let i = 0; i < len; i += CHUNK) {
      const end = Math.min(len, i + CHUNK)
      const arr = new Array(end - i)
      for (let j = i; j < end; j++) {
        arr[j - i] = raw.charCodeAt(j) & 0xff
      }
      chunks.push(String.fromCharCode.apply(null, arr))
    }
    return JSON.stringify({
      ok: true,
      mime: mime || 'application/octet-stream',
      base64: btoa(chunks.join('')),
      byteLength: len,
      finalUrl: xhr.responseURL || target.href
    })
  } catch (err: any) {
    return JSON.stringify({ ok: false, mime: '', error: String(err && err.message ? err.message : err) })
  }
}
