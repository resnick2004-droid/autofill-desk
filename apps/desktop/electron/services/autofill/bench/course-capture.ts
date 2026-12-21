/**
 * Course capture & offline replay for grounding benchmarks (dev only; docs/quality/process.md).
 *
 * Capture: the app's own grounding runs live for each assignment of a course through a RECORDING
 * browser that saves every page it opens (serialized DOM incl. shadow roots and same-origin frames),
 * the page after every click, and every document fetch. Read-only — it does exactly what a live run
 * does, nothing is clicked that saves.
 *
 * Replay: the same grounding code runs against a REPLAY browser — a hidden window on its own session
 * whose every request is answered from the capture (scripts stripped, nothing reaches the network).
 * Read scripts run on the saved pages, so extractor/scout fixes count; a page the capture never saw
 * is reported as a miss (capture coverage), never fetched.
 *
 * Item acts (eval item tab, docs/quality/process.md §0): for an open-writing assignment the capture
 * also keeps the assignment page AFTER each reveal click the product makes in Review First (the
 * compose / new-thread control that only opens an editor), so an offline run can reach the saved
 * editor. Keyed by run scope + page address; matched by the clicked control's visible label
 * (normalised text equality: case and whitespace), never by selectors. Frames without an http
 * address (srcdoc / script-written editors) are kept by their position and put back as srcdoc.
 * When no word rule knows the control, the click the task chooser picked is saved the same way,
 * marked `by: 'task-chooser'` (bench/item-act-chooser.ts), so the eval's chooser stand-in can pick
 * it again. Each assignment keeps the hand-in the capture request gave it (`handIn`).
 *
 * Captures hold the student's course pages and classmates' posts: they live under the app's private
 * data folder (benchmark/course-capture/<course>/) and are never committed.
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import * as pageBundle from '../browser/page-bundle.generated'
import { PAGE_DESCRIBE_NAV_CONTROL } from '../browser/page-bundle.generated'
import { pageScriptCall } from '../browser/page-script-call'
import type { CourseHandIn } from '@copilot/shared'
import type { BrowserTabTarget } from '../browser/types'
import { handInList, normalizeFileTypes } from '../portal/course/hand-in'
import type { BrowserAttachmentFetchResult } from '../portal/documents/document-extractor'
import type { GroundingBrowser } from '../portal/fallback/grounding-browser'
import type { Scrubber } from './private-scrub'

export interface CapturedAssignment {
  id: string
  title: string
  url: string
  itemType?: string
  /** Which grounding call the task run makes: deliverable (true) or writing/form (false) */
  isDeliverable: boolean
  /**
   * How the work is handed in, as the checklist item carries it (course data, portal/course/hand-in.ts).
   * The capture decides what kind of task the page is with it, as the product does; an eval case on
   * the capture carries it to its item. Absent in captures made before 2026-12-12 and for items the
   * course data says nothing about.
   */
  handIn?: CourseHandIn[]
  handInFileTypes?: string[]
}

const HAND_IN_VALUES: ReadonlySet<CourseHandIn> = new Set<CourseHandIn>(['text', 'file', 'post', 'quiz', 'tool', 'none'])

/** The hand-in of a capture request's assignment: known values only, file types as the checklist keeps them. */
export function capturedHandIn(raw: { handIn?: unknown; handInFileTypes?: unknown }): Pick<CapturedAssignment, 'handIn' | 'handInFileTypes'> {
  const list = Array.isArray(raw.handIn) ? raw.handIn.filter((h): h is CourseHandIn => typeof h === 'string' && HAND_IN_VALUES.has(h as CourseHandIn)) : []
  const handIn = handInList(list)
  const types = normalizeFileTypes(raw.handInFileTypes)
  return { ...(handIn ? { handIn } : {}), ...(handIn && types ? { handInFileTypes: types } : {}) }
}

interface PageEntry {
  file: string
  title: string
  finalUrl: string
  frames: Array<{ url: string; file: string }>
  /**
   * Frames with no http address (srcdoc, about:blank written by script), by their position in the
   * serializer's frame order (capture-page.js: document frames, then each open shadow root's).
   * Absent in captures made before 2026-12-11.
   */
  inlineFrames?: Array<{ i: number; file: string }>
}

/** The control a reveal click was made on, as its visible label reads (buildDescribeNavControlScript). */
export interface ItemActControl {
  label: string
  role?: string
  tag?: string
}

/**
 * One saved "after click" state of an assignment page. `from` is the state the click was made on:
 * absent = the page as opened; else the `after` file of an earlier act on the same page (a chain).
 */
export interface ItemAct {
  control: ItemActControl
  /**
   * Who picked the control: `task-chooser` = no word rule knew a compose control, and the task
   * chooser (`decideUniversalTaskStep`, goal `open-writing-editor`) picked it, its click judged by
   * outcome (`openedWritingBox`). Absent = the word rule (`revealWritingEditor`). The eval's stand-in
   * for the chooser answers with a control saved this way (eval/llm-tap.ts).
   */
  by?: 'task-chooser'
  from?: string
  /** File holding the serialized page after the click (inert HTML, like every saved page). */
  after: string
  /** Address the page showed after the click (normalized; often the same as the page's). */
  url: string
  title: string
  /** Every frame that had a readable document: http ones are served by address, others as srcdoc. */
  frames: Array<{ i: number; url: string; file: string }>
  capturedAt: string
}

export interface CaptureIndex {
  version: 1
  course: string
  courseUrl: string
  createdAt: string
  assignments: CapturedAssignment[]
  /** normalized URL → page */
  pages: Record<string, PageEntry>
  /** requested URL (normalized) → normalized final URL after redirects */
  aliases: Record<string, string>
  /** `${pageKey}#act:${hash}` → script result and the page state after it (clicks) */
  acts: Record<string, { result: string; after?: string }>
  /** normalized URL → file holding the raw in-tab fetch result */
  fetchInTab: Record<string, string>
  /** normalized URL → file holding the public-fetch result */
  fetchPublic: Record<string, string>
  /** What grounding gave the writer LIVE, per mode ('ai' | 'rules') and assignment id: replay fidelity */
  live?: Record<string, Record<string, { verdict: string; sources: string[]; log?: string[] }>>
  /** `${scope}::${normalized page url}` → saved after-click states of that page (eval item tab) */
  itemActs?: Record<string, ItemAct[]>
  /**
   * A run of this capture read the course's table of contents as its outline
   * (portal/course/outline-source.ts; set by the recorder when it sees that read), so a replay may
   * read it the same way. Absent in captures made before 2026-12-13: their replays never try the
   * outline reader (they hold none of its clicks) and run as they always did.
   */
  outline?: boolean
}

/** Label comparison for item acts: Unicode-normalised, case- and whitespace-insensitive equality. */
export function normalizeItemActLabel(label: string): string {
  return String(label || '').normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase()
}

/**
 * Read-only description of the control the app is about to click (`data-af-nav` id from the
 * universal action map; searched through open shadow roots and same-origin frames): its visible
 * label (aria-label, aria-labelledby, text, title/value, image alt), role and tag. Used the same way
 * when an item act is captured and when it is replayed, so both read the same label.
 */
export function buildDescribeNavControlScript(elementId: string): string {
  return pageScriptCall(PAGE_DESCRIBE_NAV_CONTROL, { id: elementId })
}

/** Elements whose content is raw text (no tags inside): their bodies are never read as markup. */
const RAW_TEXT_TAGS = new Set(['script', 'style', 'textarea', 'title', 'noscript', 'xmp', 'iframe', 'noembed', 'noframes', 'plaintext'])

/** One attribute of a scanned tag; `from` includes the whitespace before it, `to` ends after its value. */
interface ScannedAttr {
  name: string
  value: string | null
  from: number
  to: number
}

/** One start or end tag found by scanTags, with offsets into the scanned text. */
interface ScannedTag {
  start: number
  end: number
  /** Name as written (case kept) and lower-cased. */
  rawName: string
  name: string
  closing: boolean
  attrs: ScannedAttr[]
}

const isSpace = (c: string): boolean => c === ' ' || c === '\n' || c === '\t' || c === '\f' || c === '\r'
const isLetter = (c: string): boolean => (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z')

/** Reads the tag that starts at `<` (offset `at`), attributes parsed the way a browser does. */
function readTag(html: string, at: number): ScannedTag | null {
  const n = html.length
  let p = at + 1
  const closing = html[p] === '/'
  if (closing) p++
  const nameStart = p
  while (p < n && !isSpace(html[p]) && html[p] !== '/' && html[p] !== '>') p++
  const rawName = html.slice(nameStart, p)
  const attrs: ScannedAttr[] = []
  for (;;) {
    const from = p
    while (p < n && (isSpace(html[p]) || html[p] === '/')) p++
    if (p >= n) return null
    if (html[p] === '>') return { start: at, end: p + 1, rawName, name: rawName.toLowerCase(), closing, attrs }
    const nameAt = p
    p++ // a first `=` belongs to the name
    while (p < n && !isSpace(html[p]) && html[p] !== '/' && html[p] !== '>' && html[p] !== '=') p++
    const name = html.slice(nameAt, p).toLowerCase()
    let q = p
    while (q < n && isSpace(html[q])) q++
    let value: string | null = null
    if (html[q] === '=') {
      q++
      while (q < n && isSpace(html[q])) q++
      const quote = html[q]
      if (quote === '"' || quote === "'") {
        const close = html.indexOf(quote, q + 1)
        if (close < 0) return null
        value = html.slice(q + 1, close)
        p = close + 1
      } else {
        const vs = q
        while (q < n && !isSpace(html[q]) && html[q] !== '>') q++
        value = html.slice(vs, q)
        p = q
      }
    }
    attrs.push({ name, value, from, to: p })
  }
}

/**
 * The start and end tags of an HTML text, read the way a browser tokenizes it: comments, doctype and
 * processing instructions are skipped, attribute values are opaque (an escaped document inside a
 * `srcdoc` stays one value), and the bodies of raw-text elements (script, style, textarea, iframe…)
 * are not read as markup — their end tag is still returned.
 */
function scanTags(html: string): ScannedTag[] {
  const out: ScannedTag[] = []
  const lower = html.toLowerCase()
  const n = html.length
  let p = 0
  while (p < n) {
    const lt = html.indexOf('<', p)
    if (lt < 0 || lt + 1 >= n) break
    const c = html[lt + 1]
    if (html.startsWith('<!--', lt)) {
      // `<!-->` and `<!--->` close at once; otherwise the comment runs to `-->` (or `--!>`)
      if (html.startsWith('<!-->', lt)) p = lt + 5
      else if (html.startsWith('<!--->', lt)) p = lt + 6
      else {
        const a = html.indexOf('-->', lt + 4)
        const b = html.indexOf('--!>', lt + 4)
        const close = a < 0 ? b : b < 0 ? a : Math.min(a, b)
        p = close < 0 ? n : close + (close === b ? 4 : 3)
      }
      continue
    }
    if (c === '!' || c === '?' || (c === '/' && lt + 2 < n && !isLetter(html[lt + 2]) && html[lt + 2] !== '>')) {
      const close = html.indexOf('>', lt + 2)
      p = close < 0 ? n : close + 1
      continue
    }
    if (!isLetter(c) && !(c === '/' && lt + 2 < n && isLetter(html[lt + 2]))) {
      p = lt + 1
      continue
    }
    const tag = readTag(html, lt)
    if (!tag) break
    out.push(tag)
    p = tag.end
    if (!tag.closing && RAW_TEXT_TAGS.has(tag.name)) {
      if (tag.name === 'plaintext') break
      // The body runs to the first `</name` followed by whitespace, `/` or `>`
      let from = p
      for (;;) {
        const close = lower.indexOf(`</${tag.name}`, from)
        if (close < 0) {
          p = n
          break
        }
        const after = html[close + 2 + tag.name.length]
        if (after === undefined || after === '>' || after === '/' || isSpace(after)) {
          p = close
          break
        }
        from = close + 2
      }
    }
  }
  return out
}

/** Applies non-overlapping text edits (any order) to `html`. */
function applyEdits(html: string, edits: Array<{ start: number; end: number; text: string }>): string {
  if (!edits.length) return html
  const sorted = [...edits].sort((a, b) => a.start - b.start || a.end - b.end)
  let out = ''
  let at = 0
  for (const e of sorted) {
    if (e.start < at) continue
    out += html.slice(at, e.start) + e.text
    at = e.end
  }
  return out + html.slice(at)
}

/** The tag's text with some attributes left out (their leading whitespace too). */
function tagWithout(html: string, tag: ScannedTag, drop: (a: ScannedAttr) => boolean, head?: string): string {
  const nameEnd = tag.start + 1 + (tag.closing ? 1 : 0) + tag.rawName.length
  let out = head ?? html.slice(tag.start, nameEnd)
  let at = nameEnd
  for (const a of tag.attrs) {
    if (drop(a)) {
      out += html.slice(at, a.from)
      at = a.to
    }
  }
  return out + html.slice(at, tag.end)
}

/**
 * Puts saved frame documents back into a saved page as `srcdoc` (frames that had no http address).
 * Frame positions follow the serializer (capture-page.js): the document's iframe/frame elements in
 * document order, then those of each open shadow root in the order the roots were found — which is
 * the order their declarative `<template shadowrootmode>` elements open in the saved HTML. Tags
 * inside ordinary <template> content, comments and raw-text elements are not frames. An existing
 * `srcdoc` (an editor's own empty skeleton) is replaced, and `sandbox` dropped (the copy's scripts
 * are inert anyway) so the app can read inside the frame. `onInjected` gets how many went back.
 */
export function injectInlineFrames(
  html: string,
  frames: Array<{ i: number; html: string }>,
  onInjected?: (count: { injected: number; framesInPage: number }) => void
): string {
  if (!frames.length) {
    onInjected?.({ injected: 0, framesInPage: -1 })
    return html
  }
  const found: Array<{ tag: ScannedTag; root: number }> = []
  const stack: Array<{ shadow: boolean; root: number }> = []
  let roots = 0
  for (const tag of scanTags(html)) {
    if (tag.name === 'template') {
      if (tag.closing) stack.pop()
      else {
        const inOrdinary = stack.some((t) => !t.shadow)
        const shadow = !inOrdinary && tag.attrs.some((a) => a.name === 'shadowrootmode')
        stack.push({ shadow, root: shadow ? ++roots : -1 })
      }
      continue
    }
    if (tag.closing) continue
    if ((tag.name === 'iframe' || tag.name === 'frame') && !stack.some((t) => !t.shadow)) {
      const inner = [...stack].reverse().find((t) => t.shadow)
      found.push({ tag, root: inner ? inner.root : 0 })
    }
  }
  const ordered = [...found].sort((a, b) => a.root - b.root || a.tag.start - b.tag.start)
  const want = new Map(frames.map((f) => [f.i, f.html]))
  const edits: Array<{ start: number; end: number; text: string }> = []
  ordered.forEach((f, i) => {
    const doc = want.get(i)
    if (doc == null) return
    const t = f.tag
    const kept = tagWithout(html, t, (a) => a.name === 'sandbox' || a.name === 'srcdoc')
    // Drop the closing `>` (and a self-closing slash) to append the srcdoc attribute
    const open = kept.slice(0, -1).replace(/\s*\/\s*$/, '')
    const esc = doc.replace(/&/g, '&amp;').replace(/"/g, '&quot;')
    edits.push({ start: t.start, end: t.end, text: `${open} srcdoc="${esc}">` })
  })
  onInjected?.({ injected: edits.length, framesInPage: ordered.length })
  return applyEdits(html, edits)
}

export const normalizeCaptureUrl = (u: string): string => (u || '').split('#')[0].replace(/\/+$/, '')

/**
 * A saved frame's own address, '' when it has none: a frame with no `src`, and a frame its page's
 * script wrote (`document.open()` gives such a document its parent's address: a rich-text editor's
 * frame is made this way, and a browser that reports frame addresses reports the page's own). A
 * frame without an address is put back into the page by its place, never fetched.
 */
export function frameOwnAddress(frameUrl: string | null | undefined, pageUrl: string): string {
  if (!/^https?:/i.test(frameUrl || '')) return ''
  const n = normalizeCaptureUrl(frameUrl as string)
  return n === normalizeCaptureUrl(pageUrl) ? '' : n
}
const hash = (s: string): string => createHash('sha1').update(s).digest('hex').slice(0, 16)

/**
 * What the live layout hid (marked by capture-page.js, since stylesheets don't travel with the DOM),
 * restyled so text extraction on the copy sees what the student's browser showed.
 */
const HIDDEN_MARK_CSS =
  '<style data-af-replay>[data-af-h="n"]{display:none!important}[data-af-h="v"]{visibility:hidden!important}' +
  '[data-af-h="s"]{position:absolute!important;width:1px!important;height:1px!important;overflow:hidden!important;clip:rect(0 0 0 0)!important;white-space:nowrap!important}' +
  // Shown live although its own inline style hides it (a stylesheet the copy lacks overrode it)
  '[data-af-s~="v"]{visibility:visible!important}' +
  ['block', 'inline', 'inline-block', 'flex', 'inline-flex', 'grid', 'contents', 'table', 'list-item'].map((d) => `[data-af-s~="d-${d}"]{display:${d}!important}`).join('') +
  '</style>'

/**
 * Makes a saved page inert: the saved DOM is read as it was captured. Read tag by tag (never by
 * patterns over the whole text, which cut through escaped attribute values such as a frame's own
 * `srcdoc` skeleton): inline `on…` handler attributes, meta refresh and a meta content security
 * policy are dropped, and scripts are
 * either dropped (`scripts: 'drop'`, the default) or kept as inert text (`'inert'`: type
 * `text/x-af-inert`, so readers of inline scripts still see them but nothing runs or loads).
 * Hidden-layout marks from the capture are restyled in the document and in each shadow root.
 */
export function inertCapturedHtml(html: string, opts: { scripts?: 'drop' | 'inert' } = {}): string {
  const mode = opts.scripts ?? 'drop'
  const marks = html.includes('data-af-h=')
  const edits: Array<{ start: number; end: number; text: string }> = []
  const tags = scanTags(html)
  let headDone = false
  for (let k = 0; k < tags.length; k++) {
    const t = tags[k]
    if (t.closing) continue
    const isHandler = (a: ScannedAttr): boolean => /^on[a-z]/.test(a.name)
    if (t.name === 'script') {
      const close = tags[k + 1] && tags[k + 1].closing && tags[k + 1].name === 'script' ? tags[k + 1] : null
      if (mode === 'drop') {
        edits.push({ start: t.start, end: close ? close.end : html.length, text: '' })
      } else {
        const drop = (a: ScannedAttr): boolean => isHandler(a) || a.name === 'type' || a.name === 'nonce' || a.name === 'integrity'
        edits.push({ start: t.start, end: t.end, text: tagWithout(html, t, drop, '<script type="text/x-af-inert"') })
      }
      if (close) k++
      continue
    }
    if (t.name === 'meta') {
      const equiv = t.attrs.find((a) => a.name === 'http-equiv')
      // A refresh would navigate the copy away; a saved content policy would only block the copy's
      // own helper script offline (eval/case-pages.ts DEFINE_CUSTOM_ELEMENTS)
      const how = (equiv?.value || '').trim().toLowerCase()
      if (how === 'refresh' || how === 'content-security-policy') {
        edits.push({ start: t.start, end: t.end, text: '' })
        continue
      }
    }
    const handlers = t.attrs.some(isHandler)
    const cssAfter =
      marks &&
      ((t.name === 'template' && t.attrs.some((a) => a.name === 'shadowrootmode')) || (t.name === 'head' && !headDone))
    if (t.name === 'head') headDone = true
    if (!handlers && !cssAfter) continue
    const text = handlers ? tagWithout(html, t, isHandler) : html.slice(t.start, t.end)
    edits.push({ start: t.start, end: t.end, text: cssAfter ? `${text}${HIDDEN_MARK_CSS}` : text })
  }
  const out = applyEdits(html, edits)
  // Document styles don't reach into shadow roots: each declarative root got its own copy above
  return marks && !headDone ? `${HIDDEN_MARK_CSS}${out}` : out
}

export class CourseCaptureStore {
  readonly index: CaptureIndex

  /**
   * `scrub`: a capture of a past course read with the student's private words in hand
   * (bench/past-course-read.ts): every page, frame, answer and the index pass through it before
   * they are written.
   */
  constructor(
    readonly dir: string,
    init?: { course: string; courseUrl: string; assignments: CapturedAssignment[] },
    private readonly scrub?: Scrubber
  ) {
    const indexPath = join(dir, 'capture.json')
    if (init) {
      mkdirSync(join(dir, 'files'), { recursive: true, mode: 0o700 })
      const prev = existsSync(indexPath) ? (JSON.parse(readFileSync(indexPath, 'utf8')) as CaptureIndex) : null
      // Re-capturing adds to what's there (more coverage); assignments are merged by id (a listed
      // assignment replaces its old entry, the others stay)
      const listed = new Set(init.assignments.map((a) => a.id))
      this.index = {
        version: 1,
        course: init.course,
        courseUrl: init.courseUrl,
        createdAt: new Date().toISOString(),
        assignments: [...(prev?.assignments ?? []).filter((a) => !listed.has(a.id)), ...init.assignments],
        pages: prev?.pages ?? {},
        aliases: prev?.aliases ?? {},
        acts: prev?.acts ?? {},
        fetchInTab: prev?.fetchInTab ?? {},
        fetchPublic: prev?.fetchPublic ?? {},
        live: prev?.live ?? {},
        itemActs: prev?.itemActs ?? {},
        ...(prev?.outline ? { outline: true } : {})
      }
    } else {
      this.index = JSON.parse(readFileSync(indexPath, 'utf8')) as CaptureIndex
    }
  }

  /**
   * The run pages are saved under ("ai:<assignment id>"). LMS pages change with session state (a
   * content tree reopens the module viewed last), so each assignment's run keeps its own copy;
   * replay prefers the same run's copy and falls back to any other run's.
   */
  scope = ''

  private scoped(url: string): string {
    return this.scope ? `${this.scope}::${url}` : url
  }

  save(): void {
    writeFileSync(join(this.dir, 'capture.json'), JSON.stringify(this.scrub ? this.scrub.json(this.index) : this.index), { mode: 0o600 })
  }

  /**
   * Forgets everything one run recorded (signed-out runs saved only login pages) and deletes files no
   * other entry still uses.
   */
  dropScope(scope: string): void {
    if (!scope) return
    const prefix = `${scope}::`
    const filesOf = (v: unknown): string[] =>
      typeof v === 'string'
        ? (/\.dat$/.test(v) ? [v] : [])
        : v && typeof v === 'object'
          ? Object.values(v as Record<string, unknown>).flatMap(filesOf)
          : []
    const dropped: string[] = []
    for (const map of [this.index.pages, this.index.aliases, this.index.acts, this.index.itemActs ?? {}] as Array<Record<string, unknown>>) {
      for (const k of Object.keys(map)) {
        if (!k.startsWith(prefix)) continue
        dropped.push(...filesOf(map[k]))
        delete map[k]
      }
    }
    const { live: _live, ...rest } = this.index
    const still = new Set(filesOf(rest))
    for (const f of new Set(dropped)) if (!still.has(f)) rmSync(join(this.dir, 'files', f), { force: true })
  }

  writeFile(raw: string): string {
    const content = this.scrub ? (this.scrub.body(Buffer.from(raw, 'utf8'), 'text/plain') as Buffer).toString('utf8') : raw
    const name = `${hash(content)}.dat`
    const p = join(this.dir, 'files', name)
    if (!existsSync(p)) writeFileSync(p, content, { mode: 0o600 })
    return name
  }

  readFile(name: string): string {
    return readFileSync(join(this.dir, 'files', name), 'utf8')
  }

  /** Saves a serialized page (capture-page.js output) under its final URL and the requested one. */
  putPage(requestedUrl: string, serialized: string, stateKey?: string): string | null {
    let page: { url?: string; title?: string; html?: string; frames?: Array<{ i?: number; url?: string; html?: string | null }> }
    try {
      page = JSON.parse(serialized)
    } catch {
      return null
    }
    if (!page.html) return null
    const finalUrl = normalizeCaptureUrl(page.url || requestedUrl)
    const key = stateKey ?? this.scoped(finalUrl)
    const frames = (page.frames || [])
      .filter((f) => f.html && frameOwnAddress(f.url, finalUrl))
      .map((f) => ({ url: frameOwnAddress(f.url, finalUrl), file: this.writeFile(f.html as string) }))
    const inlineFrames = (page.frames || [])
      .filter((f) => typeof f.i === 'number' && f.html && !frameOwnAddress(f.url, finalUrl))
      .map((f) => ({ i: f.i as number, file: this.writeFile(f.html as string) }))
    this.index.pages[key] = { file: this.writeFile(page.html), title: page.title || '', finalUrl, frames, ...(inlineFrames.length ? { inlineFrames } : {}) }
    if (!stateKey) this.index.aliases[this.scoped(normalizeCaptureUrl(requestedUrl))] = key
    return key
  }

  /**
   * Saves the page after a reveal click on `pageUrl` (the page as opened, or the state `from`). A
   * second capture of the same click (same state, same label) replaces the first. `by` marks a
   * control the task chooser picked (`ItemAct.by`).
   */
  putItemAct(pageUrl: string, control: ItemActControl, serialized: string, from?: string, by?: ItemAct['by']): ItemAct | null {
    let page: { url?: string; title?: string; html?: string; frames?: Array<{ i?: number; url?: string; html?: string | null }> }
    try {
      page = JSON.parse(serialized)
    } catch {
      return null
    }
    if (!page.html || !normalizeItemActLabel(control.label)) return null
    const stateUrl = normalizeCaptureUrl(page.url || pageUrl)
    const act: ItemAct = {
      control: { label: control.label.slice(0, 160), ...(control.role ? { role: control.role } : {}), ...(control.tag ? { tag: control.tag } : {}) },
      ...(by ? { by } : {}),
      ...(from ? { from } : {}),
      after: this.writeFile(page.html),
      url: stateUrl,
      title: page.title || '',
      frames: (page.frames || [])
        .filter((f) => typeof f.i === 'number' && f.html)
        .map((f) => ({ i: f.i as number, url: frameOwnAddress(f.url, stateUrl), file: this.writeFile(f.html as string) })),
      capturedAt: new Date().toISOString()
    }
    const key = this.scoped(normalizeCaptureUrl(pageUrl))
    const acts = (this.index.itemActs ??= {})
    const label = normalizeItemActLabel(control.label)
    acts[key] = [...(acts[key] ?? []).filter((a) => !((a.from ?? '') === (from ?? '') && normalizeItemActLabel(a.control.label) === label)), act]
    return act
  }

  /**
   * The saved after-click state for a click on `control` while `pageUrl` shows `from` (absent = the
   * page as opened): this run scope's first, then any scope's. Label equality after normalisation;
   * role and tag only break ties.
   */
  findItemAct(pageUrl: string, from: string | undefined, control: ItemActControl): ItemAct | null {
    const acts = this.index.itemActs
    if (!acts) return null
    const n = normalizeCaptureUrl(pageUrl)
    const label = normalizeItemActLabel(control.label)
    if (!label) return null
    for (const k of this.itemActKeys(n)) {
      const hits = (acts[k] ?? []).filter((a) => (a.from ?? '') === (from ?? '') && normalizeItemActLabel(a.control.label) === label)
      if (!hits.length) continue
      const exact = hits.find((a) => (a.control.role ?? '') === (control.role ?? '') && (a.control.tag ?? '') === (control.tag ?? ''))
      return exact ?? hits[hits.length - 1]
    }
    return null
  }

  /** Every saved after-click state for a click while `pageUrl` shows `from`, in `findItemAct`'s order. */
  itemActsAt(pageUrl: string, from: string | undefined): ItemAct[] {
    const acts = this.index.itemActs
    if (!acts) return []
    return this.itemActKeys(normalizeCaptureUrl(pageUrl)).flatMap((k) => (acts[k] ?? []).filter((a) => (a.from ?? '') === (from ?? '')))
  }

  /** Item-act keys for a normalized page address: this run scope's, unscoped, then any scope's. */
  private itemActKeys(n: string): string[] {
    const acts = this.index.itemActs ?? {}
    return [...new Set([this.scoped(n), n, ...Object.keys(acts).filter((k) => k.endsWith(`::${n}`))])]
  }

  /** Pages as opened (not click states), this run's first, then the same mode's, then any. */
  private openedKeys(match: (url: string) => boolean): string[] {
    const urlOf = (k: string): string => (k.includes('::') ? k.slice(k.indexOf('::') + 2) : k)
    const mode = this.scope.split(':')[0]
    const rank = (k: string): number => (k.startsWith(`${this.scope}::`) ? 0 : mode && k.startsWith(`${mode}:`) ? 1 : 2)
    return Object.keys(this.index.pages)
      .filter((k) => !k.includes('#act:') && match(urlOf(k)))
      .sort((a, b) => rank(a) - rank(b))
  }

  resolvePage(url: string): string | null {
    const n = normalizeCaptureUrl(url)
    for (const k of [this.scoped(n), n]) {
      if (this.index.pages[k]) return k
      const alias = this.index.aliases[k]
      if (alias && this.index.pages[alias]) return alias
    }
    const viaAlias = Object.entries(this.index.aliases).find(([from, to]) => from.endsWith(`::${n}`) && this.index.pages[to])
    return this.openedKeys((u) => u === n)[0] ?? viaAlias?.[1] ?? null
  }

  /** Same page path captured with another query string (a page as opened, not a click state). */
  resolvePageByPath(url: string): string | null {
    const path = (u: string): string => normalizeCaptureUrl(u).split('?')[0].replace(/\/+$/, '')
    const want = path(url)
    return this.openedKeys((u) => path(u) === want)[0] ?? null
  }
}

/** Compiled page scripts by name, longest text first (page-bundle.generated.ts). */
const PAGE_MODULES: Array<[string, string]> = Object.entries(pageBundle as Record<string, unknown>)
  .filter((e): e is [string, string] => typeof e[1] === 'string' && e[1].length > 0)
  .sort((a, b) => b[1].length - a[1].length)

/**
 * What a click IS, apart from the source text of the script that makes it: a call of a compiled
 * page script (`pageScriptCall`) is named by the script and its arguments —
 * `PAGE_IN_PAGE_NAV_CLICK.run({"want":"week 3"})`. A saved click result must outlive every edit
 * of the script (rebuilding the bundle changes its text): keyed by the text, the whole
 * click-navigation regression set went stale the day the scripts were recompiled. Any other
 * script is named by its own text.
 */
export function actIdentity(js: string): string {
  for (const [name, text] of PAGE_MODULES) {
    if (js.length > text.length && js.startsWith(text) && js.startsWith('.run(', text.length)) {
      return `${name}${js.slice(text.length)}`
    }
  }
  return js
}

export const actKey = (pageKey: string, js: string): string => `${pageKey}#act:${hash(actIdentity(js))}`

/** Wraps the live browser: everything grounding sees is saved to the capture. */
export function createRecordingBrowser(
  inner: GroundingBrowser,
  store: CourseCaptureStore,
  serializeJs: string,
  onLog?: (msg: string) => void
): GroundingBrowser {
  const current = new Map<string, string>() // tab id → page key it shows
  const tabId = (t: BrowserTabTarget): string => `${t.windowId}:${t.tabId}`
  const snap = async (tab: BrowserTabTarget, requested: string, stateKey?: string): Promise<void> => {
    try {
      const raw = await inner.read(tab, serializeJs)
      const key = store.putPage(requested, raw, stateKey)
      if (key) current.set(tabId(tab), key)
      else onLog?.(`could not serialize ${requested.slice(0, 80)}`)
    } catch (err) {
      onLog?.(`serialize failed: ${err instanceof Error ? err.message.slice(0, 120) : String(err)}`)
    }
  }
  return {
    async open(from, url, signal, timeoutMs) {
      const tab = await inner.open(from, url, signal, timeoutMs)
      if (tab) await snap(tab, url)
      return tab
    },
    async navigate(tab, url, signal, timeoutMs) {
      const moved = await inner.navigate(tab, url, signal, timeoutMs)
      if (moved) await snap(moved, url)
      return moved
    },
    read: (tab, js) => {
      // The outline reader's own read of a table of contents: this capture can replay that walk
      if (!store.index.outline && actIdentity(js) === 'PAGE_COURSE_OUTLINE.run()') store.index.outline = true
      return inner.read(tab, js)
    },
    async act(tab, js) {
      const result = await inner.act(tab, js)
      const pageKey = current.get(tabId(tab)) ?? normalizeCaptureUrl(tab.url)
      const key = actKey(pageKey, js)
      const entry: { result: string; after?: string } = { result }
      if (String(result).includes('clicked')) {
        // Let the page render what the click revealed, then save that state too
        await new Promise((r) => setTimeout(r, 1800))
        await snap(tab, tab.url, `${key}#after`)
        entry.after = `${key}#after`
      }
      store.index.acts[key] = entry
      return result
    },
    async fetchInTab(tab, url, js) {
      const raw = await inner.fetchInTab(tab, url, js)
      if (raw) store.index.fetchInTab[normalizeCaptureUrl(url)] = store.writeFile(raw)
      return raw
    },
    async fetchPublic(url, signal) {
      const res = await inner.fetchPublic(url, signal)
      store.index.fetchPublic[normalizeCaptureUrl(url)] = store.writeFile(JSON.stringify(res))
      return res
    },
    close: (tab) => inner.close(tab),
    wait: (ms, signal) => inner.wait(ms, signal)
  }
}

export interface ReplayMiss {
  /** page-approx: served the same page path captured with another query string */
  kind: 'page' | 'page-approx' | 'act' | 'fetch-in-tab' | 'fetch-public'
  url: string
}

/** Minimal window surface the replay browser needs (an Electron BrowserWindow in the app). */
export interface ReplayWindow {
  load(url: string): Promise<void>
  run(js: string): Promise<unknown>
  destroy(): void
}

/** A script on a replayed page answers within this, or counts as unanswered (''). */
export const REPLAY_SCRIPT_TIMEOUT_MS = 30_000

/**
 * Offline browser over a capture. `makeWindow` creates a window whose session answers requests via
 * `serve` (set up by the caller with Electron's protocol API); `setServing` tells it which saved
 * state to serve for a URL on the next load (after-click states share the page's URL).
 */
export function createReplayBrowser(params: {
  store: CourseCaptureStore
  makeWindow: () => ReplayWindow
  setServing: (url: string, html: string | null) => void
  misses: ReplayMiss[]
  /** Default REPLAY_SCRIPT_TIMEOUT_MS. */
  scriptTimeoutMs?: number
}): GroundingBrowser & { closeAll(): void } {
  const { store, makeWindow, setServing, misses } = params
  const scriptTimeoutMs = params.scriptTimeoutMs ?? REPLAY_SCRIPT_TIMEOUT_MS
  /** `dead`: a script on this tab's page did not answer in time; nothing more is asked of it until it shows another page. */
  const tabs = new Map<string, { win: ReplayWindow; key: string; dead?: boolean }>()
  let seq = 0

  const show = async (tabIdStr: string, key: string): Promise<BrowserTabTarget> => {
    const entry = store.index.pages[key]
    if (!/^https?:\/\//i.test(entry.finalUrl)) {
      // The live tab ended on a page of the browser's own (a load that failed): there is nothing
      // to load. The tab is one no script answers on, as it was live (a window asked to run a
      // script on a page that never loads would wait for ever)
      tabs.get(tabIdStr)?.win.destroy()
      tabs.delete(tabIdStr)
      return { appName: 'replay', engine: 'chromium', windowId: 'replay', tabId: tabIdStr, url: entry.finalUrl, title: entry.title }
    }
    let t = tabs.get(tabIdStr)
    if (!t) {
      t = { win: makeWindow(), key }
      tabs.set(tabIdStr, t)
    }
    t.key = key
    t.dead = false
    setServing(entry.finalUrl, inertCapturedHtml(store.readFile(entry.file)))
    for (const f of entry.frames) setServing(f.url, inertCapturedHtml(store.readFile(f.file)))
    await t.win.load(entry.finalUrl).catch(() => undefined)
    return { appName: 'replay', engine: 'chromium', windowId: 'replay', tabId: tabIdStr, url: entry.finalUrl, title: entry.title }
  }

  const goto = async (tabIdStr: string, url: string): Promise<BrowserTabTarget | null> => {
    const key = store.resolvePage(url)
    if (key) return show(tabIdStr, key)
    const approx = store.resolvePageByPath(url)
    if (approx) {
      misses.push({ kind: 'page-approx', url })
      return show(tabIdStr, approx)
    }
    misses.push({ kind: 'page', url })
    return null
  }

  const run = async (tab: BrowserTabTarget, js: string): Promise<string> => {
    const t = tabs.get(tab.tabId)
    if (!t || t.dead) return ''
    // Bounded: a saved page that never finishes loading must not hold a replay for ever
    let timer: ReturnType<typeof setTimeout> | undefined
    const LATE = Symbol('late')
    const late = new Promise<typeof LATE>((resolve) => {
      timer = setTimeout(() => resolve(LATE), scriptTimeoutMs)
    })
    const got = await Promise.race([t.win.run(js).catch(() => ''), late])
    if (timer) clearTimeout(timer)
    if (got === LATE) t.dead = true
    const v = got === LATE ? '' : got
    return typeof v === 'string' ? v : v == null ? '' : JSON.stringify(v)
  }

  return {
    open: async (_from, url) => goto(String(++seq), url),
    navigate: async (tab, url) => goto(tab.tabId, url),
    read: run,
    async act(tab, js) {
      const t = tabs.get(tab.tabId)
      if (!t) return ''
      const rec = store.index.acts[actKey(t.key, js)]
      if (!rec) {
        misses.push({ kind: 'act', url: tab.url })
        return ''
      }
      if (rec.after && store.index.pages[rec.after]) await show(tab.tabId, rec.after)
      return rec.result
    },
    async fetchInTab(_tab, url) {
      const f = store.index.fetchInTab[normalizeCaptureUrl(url)]
      if (!f) {
        misses.push({ kind: 'fetch-in-tab', url })
        return ''
      }
      return store.readFile(f)
    },
    async fetchPublic(url): Promise<BrowserAttachmentFetchResult> {
      const f = store.index.fetchPublic[normalizeCaptureUrl(url)]
      if (!f) {
        misses.push({ kind: 'fetch-public', url })
        return { ok: false, mime: '', error: 'not in the capture' }
      }
      return JSON.parse(store.readFile(f)) as BrowserAttachmentFetchResult
    },
    async close(tab) {
      tabs.get(tab.tabId)?.win.destroy()
      tabs.delete(tab.tabId)
    },
    wait: async () => undefined,
    closeAll() {
      for (const t of tabs.values()) t.win.destroy()
      tabs.clear()
    }
  }
}
