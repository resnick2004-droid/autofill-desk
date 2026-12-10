/**
 * Embedded external tools (LTI frames) — perceive them, decide whether the page is only a shell
 * around one, and which frame holds the work.
 *
 * Universal pattern (not tied to any LMS or publisher): a portal page embeds an external tool in a
 * frame — often inside a web component's shadow root — whose address is a "tool launch" that
 * auto-posts to the external platform. Once launched, the frame is cross-origin: the page around it
 * has almost no text and no fields, and nothing inside the frame can be read. Reading such a page
 * finds nothing to do. The fix is to open the frame's own address in its own tab (same browser
 * session, so the launch signs the student in) and keep perceiving there.
 *
 * Signals are structural only: frame size relative to the viewport, readability (same- vs
 * cross-origin), the page's own text and fields. Never a site's markup, ids, labels or URL paths.
 * Following a launch address is navigation, never a submission; nothing is clicked.
 */
import type { DomPageSnapshot, EmbeddedFrameInfo, EmbeddedFrameScan } from '../browser/types'
import type { PortalScoutSnapshot } from './types'

/**
 * In-page ES5 source defining `afScanEmbeddedFrames()` → EmbeddedFrameScan. Walks the document,
 * every open shadow root (nested) and readable same-origin frames. Embedded by the DOM extractor,
 * the portal scout script and `buildEmbeddedFrameScanScript()`.
 */
export const EMBEDDED_FRAME_SCAN_FN = `function afScanEmbeddedFrames(){
  var TEXT_CAP = 6000;
  var vw = Math.max(1, window.innerWidth || (document.documentElement && document.documentElement.clientWidth) || 1);
  var vh = Math.max(1, window.innerHeight || (document.documentElement && document.documentElement.clientHeight) || 1);
  var pageOrigin = '';
  try { pageOrigin = window.location.origin || ''; } catch (e) {}
  var SKIP = { SCRIPT:1, STYLE:1, NOSCRIPT:1, TEMPLATE:1, OBJECT:1, EMBED:1, svg:1, SVG:1, CANVAS:1, VIDEO:1, AUDIO:1 };
  var frames = [];
  var ownText = 0;
  function isChrome(el) {
    var tag = el.tagName;
    if (tag === 'NAV' || tag === 'FOOTER') return true;
    var role = (el.getAttribute && el.getAttribute('role') || '').toLowerCase();
    return role === 'navigation' || role === 'banner' || role === 'search' || role === 'contentinfo';
  }
  // Subtree pruning: only what can never render (display:none / hidden). display:contents hosts are kept.
  function prunedEl(el) {
    try {
      if (el.hidden) return true;
      var w = el.ownerDocument && el.ownerDocument.defaultView;
      var cs = w && w.getComputedStyle(el);
      return !!cs && cs.display === 'none';
    } catch (e) { return false; }
  }
  // A frame itself: rendered, not invisible, not hidden from assistive tech.
  function hiddenFrame(el) {
    try {
      if (el.hidden || el.getAttribute('aria-hidden') === 'true') return true;
      if (typeof el.checkVisibility === 'function') return !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
      var w = el.ownerDocument && el.ownerDocument.defaultView;
      var cs = w && w.getComputedStyle(el);
      return !!cs && (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0');
    } catch (e) { return false; }
  }
  function originOf(u) {
    try { return new URL(u).origin; } catch (e) { return ''; }
  }
  function handleFrame(el, ctx) {
    var r = el.getBoundingClientRect ? el.getBoundingClientRect() : { width: 0, height: 0 };
    var w = Math.round(r.width || 0);
    var h = Math.round(r.height || 0);
    var rawSrc = el.getAttribute('src') || '';
    var resolved = '';
    try { resolved = el.src || ''; } catch (e) {}
    if (!resolved && rawSrc) { try { resolved = new URL(rawSrc, el.ownerDocument.baseURI).href; } catch (e) {} }
    var doc = null;
    var readable = false;
    var current = '';
    try {
      doc = el.contentDocument;
      if (doc && doc.documentElement) {
        readable = true;
        try { current = el.contentWindow.location.href; } catch (e) {}
      }
    } catch (e) { doc = null; readable = false; }
    if (current && !/^https?:/i.test(current)) current = '';
    var textLen = 0;
    var ctype = '';
    try { ctype = readable ? String(doc.contentType || '') : ''; } catch (e) {}
    if (readable) {
      try {
        var b = doc.body;
        textLen = String(b ? (b.innerText || b.textContent || '') : '').replace(/\\s+/g, ' ').trim().length;
      } catch (e) {}
    }
    var addr = current || resolved;
    var fo = originOf(addr);
    frames.push({
      src: rawSrc.slice(0, 2000),
      resolvedSrc: addr.slice(0, 2000),
      title: String(el.getAttribute('title') || el.getAttribute('aria-label') || el.getAttribute('name') || '').replace(/\\s+/g, ' ').trim().slice(0, 160),
      shadowDepth: ctx.shadow,
      frameDepth: ctx.frame,
      width: w,
      height: h,
      areaShare: Math.min(1, Math.round((w * h) / (vw * vh) * 1000) / 1000),
      visible: w >= 2 && h >= 2 && !hiddenFrame(el),
      readable: readable,
      crossOrigin: Boolean(fo && pageOrigin && fo !== pageOrigin),
      textLength: textLen,
      contentType: ctype
    });
    if (readable && ctx.frame < 3 && frames.length < 40) {
      walk(doc.body || doc.documentElement, { shadow: 0, frame: ctx.frame + 1, chrome: true });
    }
  }
  function walk(node, ctx) {
    if (!node || frames.length >= 40) return;
    if (node.nodeType === 3) {
      if (ctx.frame === 0 && !ctx.chrome && ownText < TEXT_CAP) {
        ownText += String(node.nodeValue || '').replace(/\\s+/g, ' ').trim().length;
      }
      return;
    }
    if (node.nodeType !== 1 && node.nodeType !== 11 && node.nodeType !== 9) return;
    if (node.nodeType === 1) {
      var tag = node.tagName;
      if (tag === 'IFRAME' || tag === 'FRAME') { handleFrame(node, ctx); return; }
      if (SKIP[tag]) return;
      if (prunedEl(node)) return;
      if (!ctx.chrome && isChrome(node)) ctx = { shadow: ctx.shadow, frame: ctx.frame, chrome: true };
      if (node.shadowRoot) walk(node.shadowRoot, { shadow: ctx.shadow + 1, frame: ctx.frame, chrome: ctx.chrome });
    }
    var kids = node.childNodes || [];
    for (var i = 0; i < kids.length; i++) walk(kids[i], ctx);
  }
  try { walk(document.body || document.documentElement, { shadow: 0, frame: 0, chrome: false }); } catch (e) {}
  return { ownTextLength: Math.min(ownText, TEXT_CAP), viewportWidth: vw, viewportHeight: vh, frames: frames };
}`

/** Standalone in-page script (single expression → JSON string) for a frame scan on any tab. */
export function buildEmbeddedFrameScanScript(): string {
  return `(function(){
  ${EMBEDDED_FRAME_SCAN_FN}
  try { return JSON.stringify(afScanEmbeddedFrames()); } catch (e) { return JSON.stringify({ ownTextLength: 0, viewportWidth: 0, viewportHeight: 0, frames: [] }); }
})()`
}

// ---------------------------------------------------------------------------------------------
// Decision (pure)
// ---------------------------------------------------------------------------------------------

/** A frame smaller than this can't hold a tool's work area (trackers, buttons, badges). */
const MIN_TOOL_WIDTH = 200
const MIN_TOOL_HEIGHT = 120
const MIN_TOOL_AREA = 40_000
/** Page's own text at or below this = a shell, whatever the frame's share of the viewport. */
const SHELL_TEXT_MAX = 400
/** A frame filling this much of the viewport makes a page with a little more text a shell too. */
const DOMINANT_AREA_SHARE = 0.4
const DOMINANT_SHELL_TEXT_MAX = 1500
/** A readable frame with less text than this is still loading or empty (e.g. an auto-post launch). */
const READABLE_EMPTY_TEXT = 40

/** IAB standard ad unit sizes (an industry standard, not a site): never treated as a tool. */
const AD_UNIT_SIZES: Array<[number, number]> = [
  [300, 250], [336, 280], [728, 90], [970, 90], [970, 250], [160, 600], [120, 600], [300, 600],
  [320, 50], [320, 100], [468, 60], [234, 60], [250, 250]
]

function isAdUnitSize(w: number, h: number): boolean {
  return AD_UNIT_SIZES.some(([aw, ah]) => Math.abs(aw - w) <= 2 && Math.abs(ah - h) <= 2)
}

/** File types that are documents to read, not tools to work in (handled by document grounding). */
const DOCUMENT_EXT_RE = /\.(?:pdf|docx?|pptx?|xlsx?|odt|odp|rtf|txt|csv|png|jpe?g|gif|webp|svg|mp4|mp3)$/i

/**
 * The frame shows a document (an embedded PDF/Office file or a viewer of one): reactive grounding
 * reads those; opening them as a "tool" would only move the task off its page.
 */
export function isEmbeddedDocumentFrame(f: Pick<EmbeddedFrameInfo, 'resolvedSrc' | 'contentType' | 'readable'>): boolean {
  if (f.readable && f.contentType && !/html|xml/i.test(f.contentType)) return true
  try {
    const u = new URL(f.resolvedSrc)
    if (DOCUMENT_EXT_RE.test(decodeURIComponent(u.pathname))) return true
    // Standard viewer parameters: a viewer page whose file/src/url parameter names a document
    for (const [, v] of u.searchParams) {
      const inner = String(v || '').split(/[?#]/)[0]
      if (DOCUMENT_EXT_RE.test(inner)) return true
    }
  } catch {
    // not an absolute address
  }
  return false
}

function comparableAddress(u: string): string {
  return String(u || '').split('#')[0].replace(/\/+$/, '')
}

export interface EmbeddedToolDecision {
  /** Open `url` in its own tab and keep perceiving there */
  follow: boolean
  url?: string
  frame?: EmbeddedFrameInfo
  reason: string
}

export interface EmbeddedToolPageInput {
  scan: EmbeddedFrameScan | null | undefined
  pageUrl: string
  /** Fields the student could answer on the page itself (search boxes excluded) */
  answerableFieldCount: number
  /** Addresses already followed in this flow (never follow one twice) */
  alreadyFollowed?: Iterable<string>
}

/**
 * Is this page a shell around an unreadable embedded tool, and which frame is the work?
 * Follow only when (1) one visible frame big enough to hold a tool dominates every other such
 * frame, (2) that frame can't be read from the page (cross-origin / not loaded / empty launch),
 * and (3) the page itself has no answerable fields and little text of its own.
 */
export function decideEmbeddedToolFollow(input: EmbeddedToolPageInput): EmbeddedToolDecision {
  const scan = input.scan
  if (!scan || !Array.isArray(scan.frames) || scan.frames.length === 0) {
    return { follow: false, reason: 'no embedded frames' }
  }
  const followed = new Set([...(input.alreadyFollowed ?? [])].map(comparableAddress))
  const pageAddr = comparableAddress(input.pageUrl)

  const sizable = scan.frames.filter(
    (f) =>
      f.visible &&
      f.width >= MIN_TOOL_WIDTH &&
      f.height >= MIN_TOOL_HEIGHT &&
      f.width * f.height >= MIN_TOOL_AREA &&
      !(isAdUnitSize(f.width, f.height) && f.areaShare < 0.5)
  )
  if (sizable.length === 0) return { follow: false, reason: 'no visible frame large enough to hold a tool' }

  const byArea = [...sizable].sort((a, b) => b.width * b.height - a.width * a.height)
  const top = byArea[0]
  const second = byArea[1]
  if (second && second.width * second.height > 0.5 * top.width * top.height) {
    return { follow: false, frame: top, reason: `${sizable.length} comparable frames — no single embedded tool` }
  }

  if (top.readable && top.textLength >= READABLE_EMPTY_TEXT) {
    return { follow: false, frame: top, reason: 'largest frame is readable — perceived in place' }
  }
  if (isEmbeddedDocumentFrame(top)) {
    return { follow: false, frame: top, reason: 'largest frame is an embedded document — read by grounding' }
  }
  const url = top.resolvedSrc
  if (!/^https?:\/\//i.test(url || '')) {
    return { follow: false, frame: top, reason: 'largest frame has no web address' }
  }
  if (comparableAddress(url) === pageAddr) {
    return { follow: false, frame: top, reason: 'frame address is the page itself' }
  }
  if (followed.has(comparableAddress(url))) {
    return { follow: false, frame: top, reason: 'frame already followed' }
  }
  if (input.answerableFieldCount > 0) {
    return { follow: false, frame: top, reason: `page has ${input.answerableFieldCount} field(s) of its own` }
  }

  const ownText = Math.max(0, scan.ownTextLength || 0)
  const dominant = top.areaShare >= DOMINANT_AREA_SHARE
  const isShell = ownText <= SHELL_TEXT_MAX || (dominant && ownText <= DOMINANT_SHELL_TEXT_MAX)
  if (!isShell) {
    return { follow: false, frame: top, reason: `page has its own content (${ownText} chars)` }
  }

  const where = top.shadowDepth > 0 ? ` inside ${top.shadowDepth} shadow root(s)` : ''
  const why = top.readable ? 'empty/launching' : top.crossOrigin ? 'cross-origin' : 'unreadable'
  return {
    follow: true,
    url,
    frame: top,
    reason: `page is a shell (${ownText} chars, no fields) around an embedded tool${where} (${why}, ${Math.round(
      top.areaShare * 100
    )}% of view)`
  }
}

const SEARCH_RE = /\b(search|filter|find)\b/i

type SnapshotLike = Pick<DomPageSnapshot, 'url' | 'fields' | 'stepSubmitGroups' | 'embeddedFrames'>

/** The page itself has work on it (question blocks or answerable fields): never a shell. */
export function snapshotHasOwnWork(snap: Pick<DomPageSnapshot, 'fields' | 'stepSubmitGroups'>): boolean {
  if ((snap.stepSubmitGroups?.length ?? 0) > 0) return true
  return (snap.fields || []).some((f) => !SEARCH_RE.test(`${f.label} ${f.placeholder || ''}`))
}

/** Decision for a DOM-extractor snapshot (task run). `scan` overrides `snap.embeddedFrames`. */
export function decideEmbeddedToolForSnapshot(
  snap: SnapshotLike,
  opts?: { scan?: EmbeddedFrameScan | null; alreadyFollowed?: Iterable<string> }
): EmbeddedToolDecision {
  if ((snap.stepSubmitGroups?.length ?? 0) > 0) return { follow: false, reason: 'page has question blocks' }
  const answerable = (snap.fields || []).filter((f) => !SEARCH_RE.test(`${f.label} ${f.placeholder || ''}`))
  return decideEmbeddedToolFollow({
    scan: opts?.scan ?? snap.embeddedFrames,
    pageUrl: snap.url,
    answerableFieldCount: answerable.length,
    alreadyFollowed: opts?.alreadyFollowed
  })
}

/** Decision for a portal scout snapshot (sweep / external platform scouting). */
export function decideEmbeddedToolForScout(
  scout: Pick<PortalScoutSnapshot, 'url' | 'formControlCount' | 'embeddedFrames'>,
  alreadyFollowed?: Iterable<string>
): EmbeddedToolDecision {
  return decideEmbeddedToolFollow({
    scan: scout.embeddedFrames,
    pageUrl: scout.url,
    answerableFieldCount: scout.formControlCount || 0,
    alreadyFollowed
  })
}

/** Compact, address-free summary for logs. */
export function describeEmbeddedFrames(scan: EmbeddedFrameScan | null | undefined): string {
  if (!scan || !scan.frames?.length) return 'no frames'
  return scan.frames
    .slice(0, 6)
    .map(
      (f) =>
        `${f.width}x${f.height}${f.shadowDepth ? ` shadow${f.shadowDepth}` : ''}${f.frameDepth ? ` nested${f.frameDepth}` : ''} ${
          f.readable ? 'readable' : 'unreadable'
        }${f.crossOrigin ? ' cross-origin' : ''}${f.visible ? '' : ' hidden'}`
    )
    .join('; ')
}
