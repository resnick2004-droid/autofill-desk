/**
 * A course material page read for grounding (electron/.../portal/fallback/reactive-grounding.ts
 * `buildMaterialPageExtractorScript`): its main text, a transcript panel, a download link, a
 * document frame and its text, the document behind a file viewer, linked documents that hold
 * the work's details, and what the page holds for the student to act on (`holds`: boxes to tick,
 * places to answer, file hand-ins, frames — shared/readable-text.ts). Reads only. Names no site: which links are cloud-document share links is the
 * shared-document connectors' knowledge, passed in as `shareLinks`
 * (electron/.../portal/course/connectors/shared-documents.ts).
 */
import { hasShadowText, pageHoldsUnder, readableTextUnder } from '../shared/readable-text'

export interface MaterialPageArgs {
  /** Share-link patterns (RegExp sources, matched case-insensitively against a link's address). */
  shareLinks?: string[]
  /**
   * Most characters returned of the page's text, of a transcript and of a frame's text. Absent:
   * 18,000 (what the click-navigation lookup reads). A reader that hands the page on whole gives
   * a larger number.
   */
  maxChars?: number
}

const DEFAULT_MAX_CHARS = 18000

const DOC_EXT = /\.(pdf|docx?|pptx?|txt|rtf)(?:$|[?#])/i
const DOC_LABEL =
  /\b(instructions?|guidelines?|rubric|prompt|assignment\s+(?:sheet|details|description)|requirements|grading\s+criteria|project\s+(?:description|details|overview))\b/i
/** Landmarks first; `#content` / `.content-body` are generic container names, not a product's. */
const MAIN_CONTENT_SELECTOR = 'main, [role="main"], article, #content, .content-body'

/** The element that holds the page's own content: its main landmark (see above), else the body. */
export function mainContentRoot(): Element | null {
  return document.querySelector(MAIN_CONTENT_SELECTOR) || document.body
}

interface DocLink {
  text: string
  href: string
  share: boolean
  labelled: boolean
}

function cleanMultiline(s: unknown): string {
  return String(s || '')
    .replace(/ /g, ' ')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map(function (l) {
      return l.replace(/[ \t]+/g, ' ').trim()
    })
    .filter(Boolean)
    .join('\n')
}

function absUrl(u: string, base?: string): string {
  try {
    return new URL(u, base || window.location.href).href
  } catch (e) {
    return ''
  }
}

function fromViewer(u: string): string {
  if (!u) return ''
  try {
    const parsed = new URL(u, window.location.href)
    const f = parsed.searchParams.get('file') || parsed.searchParams.get('url') || parsed.searchParams.get('src')
    if (f) {
      let decoded = f
      for (let d = 0; d < 2 && /%[0-9a-f]{2}/i.test(decoded) && !DOC_EXT.test(decoded); d++) {
        try {
          decoded = decodeURIComponent(decoded)
        } catch (e2) {
          break
        }
      }
      const resolved = absUrl(decoded, parsed.href)
      if (resolved && DOC_EXT.test(resolved)) return resolved
    }
  } catch (e) {}
  return ''
}

function sharePatterns(sources: unknown): RegExp[] {
  const out: RegExp[] = []
  if (!Array.isArray(sources)) return out
  for (let i = 0; i < sources.length; i++) {
    try {
      if (typeof sources[i] === 'string' && sources[i]) out.push(new RegExp(sources[i], 'i'))
    } catch (e) {
      /* a pattern this engine cannot read: skipped */
    }
  }
  return out
}

export function materialPage(args?: MaterialPageArgs): string {
  const shareRes = sharePatterns(args && args.shareLinks)
  const isShareLink = function (href: string): boolean {
    for (let i = 0; i < shareRes.length; i++) if (shareRes[i].test(href)) return true
    return false
  }
  const hasPassword = !!document.querySelector('input[type="password"]')
  let transcriptText = ''
  const transcriptEls: any = document.querySelectorAll(
    '[class*="transcript" i], [id*="transcript" i], [aria-label*="transcript" i], [data-testid*="transcript" i], [class*="caption-list" i], [class*="captions-panel" i]'
  )
  for (let i = 0; i < transcriptEls.length; i++) {
    const txt = cleanMultiline(transcriptEls[i].innerText || transcriptEls[i].textContent || '')
    if (txt.length > transcriptText.length) transcriptText = txt
  }

  // The page's own content: its main landmark (or an article), else the conventional content
  // container names, else the whole body. No product's class names (the portals that had them put
  // them inside their main landmark, which comes first in document order).
  const mainEl: any = mainContentRoot()
  let bodyText = cleanMultiline(mainEl ? mainEl.innerText || mainEl.textContent || '' : '')
  // Text a web component keeps in its shadow root is the page's text too (`innerText` stops at the
  // host: an upload folder's whole instructions were missed that way). Read through the open
  // shadow roots when one of them holds text, and kept when that read is the fuller one.
  if (mainEl && hasShadowText(mainEl)) {
    const deep = cleanMultiline(readableTextUnder(mainEl))
    if (deep.length > bodyText.length) bodyText = deep
  }

  let downloadHref = ''
  const dlCandidates: any = document.querySelectorAll(
    'a[href*="download" i], a[href$=".pdf" i], a[href$=".docx" i], a[href$=".pptx" i], iframe[src*=".pdf" i], embed[src*=".pdf" i]'
  )
  for (let j = 0; j < dlCandidates.length; j++) {
    const el = dlCandidates[j]
    const candidateUrl = el.href || el.src || ''
    if (candidateUrl && /^https?:\/\//i.test(candidateUrl)) {
      downloadHref = candidateUrl
      break
    }
  }

  // LMS content viewers commonly wrap the actual reading/rubric in an <iframe>: capture a
  // same-origin document iframe's src (prefer file types) and/or its rendered inner text.
  let iframeSrc = ''
  let iframeText = ''
  const frames: any = document.querySelectorAll('iframe[src], iframe')
  for (let k = 0; k < frames.length; k++) {
    const fr = frames[k]
    const src = fr.src || fr.getAttribute('src') || ''
    if (!iframeSrc && src && /^https?:\/\//i.test(src) && /\.(pdf|docx|pptx|html?|txt)(?:$|[?#])/i.test(src)) {
      iframeSrc = src
    }
    try {
      const fdoc = fr.contentDocument
      if (fdoc && fdoc.body) {
        const ftxt = cleanMultiline(fdoc.body.innerText || fdoc.body.textContent || '')
        if (ftxt.length > iframeText.length) iframeText = ftxt
      }
    } catch (e) {
      /* cross-origin iframe: not readable, skip */
    }
    if (iframeSrc && iframeText.length > 400) break
  }

  // The actual document behind a file viewer ("viewer.html?file=<encoded doc url>" or a
  // data-location / data-src attribute), resolved to an absolute address.
  let documentUrl = ''
  const dataEls: any = document.querySelectorAll('[data-location], [data-src], [data-file-url], [data-url]')
  for (let m = 0; m < dataEls.length && !documentUrl; m++) {
    const dl = dataEls[m]
    const raw = dl.getAttribute('data-location') || dl.getAttribute('data-src') || dl.getAttribute('data-file-url') || dl.getAttribute('data-url') || ''
    if (raw && DOC_EXT.test(raw)) documentUrl = absUrl(raw)
  }
  if (!documentUrl) {
    const viewers: any = document.querySelectorAll('iframe, embed, object')
    for (let n = 0; n < viewers.length && !documentUrl; n++) {
      const vEl = viewers[n]
      const vSrc = vEl.getAttribute('src') || vEl.getAttribute('data') || ''
      documentUrl = fromViewer(vSrc)
      if (!documentUrl && vSrc && DOC_EXT.test(vSrc.split('?')[0])) documentUrl = absUrl(vSrc)
      if (!documentUrl) {
        try {
          documentUrl = fromViewer(vEl.contentWindow && vEl.contentWindow.location ? vEl.contentWindow.location.href : '')
        } catch (e3) {}
      }
    }
  }
  if (documentUrl && !/^https?:\/\//i.test(documentUrl)) documentUrl = ''

  // Linked documents that hold the work's details: cloud share links, document files, and links
  // labelled as instructions / guidelines / rubric.
  const docLinks: DocLink[] = []
  const seenDoc: Record<string, number> = {}
  const linkRoots: any[] = [document]
  for (let lr = 0; lr < linkRoots.length && lr < 60; lr++) {
    try {
      linkRoots[lr].querySelectorAll('*').forEach(function (el: any) {
        if (el.shadowRoot) linkRoots.push(el.shadowRoot)
        // Lesson content often lives in a same-origin iframe (LMS content viewers)
        if (el.tagName === 'IFRAME') {
          try {
            if (el.contentDocument) linkRoots.push(el.contentDocument)
          } catch (e5) {}
        }
      })
    } catch (e4) {}
  }
  linkRoots.forEach(function (root) {
    root.querySelectorAll('a[href]').forEach(function (a: any) {
      if (docLinks.length >= 10) return
      const href = a.href || ''
      if (!/^https?:\/\//i.test(href) || seenDoc[href]) return
      const text = cleanMultiline(a.innerText || a.textContent || a.getAttribute('aria-label') || a.getAttribute('title') || '')
        .replace(/\n/g, ' ')
        .slice(0, 140)
      const isShare = isShareLink(href)
      const isFile = DOC_EXT.test(href.split('#')[0])
      const isLabelled = DOC_LABEL.test(text) && !/^javascript:/i.test(href)
      if (!isShare && !isFile && !isLabelled) return
      seenDoc[href] = 1
      docLinks.push({ text: text, href: href, share: isShare, labelled: isLabelled })
    })
  })

  const stated = Number(args && args.maxChars)
  const maxChars = stated >= 1 ? Math.floor(stated) : DEFAULT_MAX_CHARS
  return JSON.stringify({
    documentUrl: documentUrl,
    url: window.location.href,
    title: document.title || '',
    hasPassword: hasPassword,
    transcriptText: transcriptText.slice(0, maxChars),
    bodyText: bodyText.slice(0, maxChars),
    downloadHref: downloadHref,
    iframeSrc: iframeSrc,
    iframeText: iframeText.slice(0, maxChars),
    docLinks: docLinks,
    holds: mainEl ? pageHoldsUnder(mainEl) : { checkboxes: 0, fields: 0, files: 0, frames: [] }
  })
}
