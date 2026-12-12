/**
 * Embedded frame scan (perception for `electron/services/autofill/portal/fallback/embedded-frames.ts`, which
 * holds the decision). Walks the document, every open shadow root (nested) and readable
 * same-origin frames, and reports each frame's size, readability and the page's own text length.
 * Structural signals only. Used by the field extractor and the portal scout directly and, through
 * the compiled string `EMBEDDED_FRAME_SCAN_FN`, by the standalone frame-scan script.
 */

/** One frame found on the page (same shape as `EmbeddedFrameInfo` in browser/types.ts). */
export interface EmbeddedFrameRecord {
  src: string
  resolvedSrc: string
  title: string
  shadowDepth: number
  frameDepth: number
  width: number
  height: number
  areaShare: number
  visible: boolean
  readable: boolean
  crossOrigin: boolean
  textLength: number
  contentType: string
}

export interface EmbeddedFrameScanResult {
  ownTextLength: number
  viewportWidth: number
  viewportHeight: number
  frames: EmbeddedFrameRecord[]
}

interface WalkContext {
  shadow: number
  frame: number
  chrome: boolean
}

const TEXT_CAP = 6000
const SKIP: Record<string, number> = { SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, TEMPLATE: 1, OBJECT: 1, EMBED: 1, svg: 1, SVG: 1, CANVAS: 1, VIDEO: 1, AUDIO: 1 }

function isChrome(el: Element): boolean {
  const tag = el.tagName
  if (tag === 'NAV' || tag === 'FOOTER') return true
  const role = ((el.getAttribute && el.getAttribute('role')) || '').toLowerCase()
  return role === 'navigation' || role === 'banner' || role === 'search' || role === 'contentinfo'
}

// Subtree pruning: only what can never render (display:none / hidden). display:contents hosts are kept.
function prunedEl(el: HTMLElement): boolean {
  try {
    if (el.hidden) return true
    const w = el.ownerDocument && el.ownerDocument.defaultView
    const cs = w && w.getComputedStyle(el)
    return !!cs && cs.display === 'none'
  } catch (e) {
    return false
  }
}

// A frame itself: rendered, not invisible, not hidden from assistive tech.
function hiddenFrame(el: HTMLElement): boolean {
  try {
    if (el.hidden || el.getAttribute('aria-hidden') === 'true') return true
    const withCheck = el as HTMLElement & { checkVisibility?: (o: object) => boolean }
    if (typeof withCheck.checkVisibility === 'function') return !withCheck.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
    const w = el.ownerDocument && el.ownerDocument.defaultView
    const cs = w && w.getComputedStyle(el)
    return !!cs && (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0')
  } catch (e) {
    return false
  }
}

function originOf(u: string): string {
  try {
    return new URL(u).origin
  } catch (e) {
    return ''
  }
}

export function afScanEmbeddedFrames(): EmbeddedFrameScanResult {
  const vw = Math.max(1, window.innerWidth || (document.documentElement && document.documentElement.clientWidth) || 1)
  const vh = Math.max(1, window.innerHeight || (document.documentElement && document.documentElement.clientHeight) || 1)
  let pageOrigin = ''
  try {
    pageOrigin = window.location.origin || ''
  } catch (e) {}
  const frames: EmbeddedFrameRecord[] = []
  let ownText = 0

  function handleFrame(el: HTMLIFrameElement, ctx: WalkContext): void {
    const r = el.getBoundingClientRect ? el.getBoundingClientRect() : { width: 0, height: 0 }
    const w = Math.round(r.width || 0)
    const h = Math.round(r.height || 0)
    const rawSrc = el.getAttribute('src') || ''
    let resolved = ''
    try {
      resolved = el.src || ''
    } catch (e) {}
    if (!resolved && rawSrc) {
      try {
        resolved = new URL(rawSrc, el.ownerDocument.baseURI).href
      } catch (e) {}
    }
    let doc: Document | null = null
    let readable = false
    let current = ''
    try {
      doc = el.contentDocument
      if (doc && doc.documentElement) {
        readable = true
        try {
          current = (el.contentWindow as Window).location.href
        } catch (e) {}
      }
    } catch (e) {
      doc = null
      readable = false
    }
    if (current && !/^https?:/i.test(current)) current = ''
    let textLen = 0
    let ctype = ''
    try {
      ctype = readable ? String((doc as Document).contentType || '') : ''
    } catch (e) {}
    if (readable) {
      try {
        const b = (doc as Document).body
        textLen = String(b ? b.innerText || b.textContent || '' : '').replace(/\s+/g, ' ').trim().length
      } catch (e) {}
    }
    const addr = current || resolved
    const fo = originOf(addr)
    frames.push({
      src: rawSrc.slice(0, 2000),
      resolvedSrc: addr.slice(0, 2000),
      title: String(el.getAttribute('title') || el.getAttribute('aria-label') || el.getAttribute('name') || '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 160),
      shadowDepth: ctx.shadow,
      frameDepth: ctx.frame,
      width: w,
      height: h,
      areaShare: Math.min(1, Math.round(((w * h) / (vw * vh)) * 1000) / 1000),
      visible: w >= 2 && h >= 2 && !hiddenFrame(el),
      readable: readable,
      crossOrigin: Boolean(fo && pageOrigin && fo !== pageOrigin),
      textLength: textLen,
      contentType: ctype
    })
    if (readable && ctx.frame < 3 && frames.length < 40) {
      const d = doc as Document
      walk(d.body || d.documentElement, { shadow: 0, frame: ctx.frame + 1, chrome: true })
    }
  }

  function walk(node: Node | null, ctx: WalkContext): void {
    if (!node || frames.length >= 40) return
    if (node.nodeType === 3) {
      if (ctx.frame === 0 && !ctx.chrome && ownText < TEXT_CAP) {
        ownText += String(node.nodeValue || '').replace(/\s+/g, ' ').trim().length
      }
      return
    }
    if (node.nodeType !== 1 && node.nodeType !== 11 && node.nodeType !== 9) return
    if (node.nodeType === 1) {
      const el = node as HTMLElement
      const tag = el.tagName
      if (tag === 'IFRAME' || tag === 'FRAME') {
        handleFrame(el as HTMLIFrameElement, ctx)
        return
      }
      if (SKIP[tag]) return
      if (prunedEl(el)) return
      if (!ctx.chrome && isChrome(el)) ctx = { shadow: ctx.shadow, frame: ctx.frame, chrome: true }
      if (el.shadowRoot) walk(el.shadowRoot, { shadow: ctx.shadow + 1, frame: ctx.frame, chrome: ctx.chrome })
    }
    const kids: ArrayLike<Node> = node.childNodes || []
    for (let i = 0; i < kids.length; i++) walk(kids[i], ctx)
  }

  try {
    walk(document.body || document.documentElement, { shadow: 0, frame: 0, chrome: false })
  } catch (e) {}
  return { ownTextLength: Math.min(ownText, TEXT_CAP), viewportWidth: vw, viewportHeight: vh, frames: frames }
}
