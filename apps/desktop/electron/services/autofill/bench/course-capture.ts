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
 * Captures hold the student's course pages and classmates' posts: they live under the app's private
 * data folder (benchmark/course-capture/<course>/) and are never committed.
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { BrowserTabTarget } from '../browser/types'
import type { BrowserAttachmentFetchResult } from '../portal/document-extractor'
import type { GroundingBrowser } from '../portal/grounding-browser'

export interface CapturedAssignment {
  id: string
  title: string
  url: string
  itemType?: string
  /** Which grounding call the task run makes: deliverable (true) or writing/form (false) */
  isDeliverable: boolean
}

interface PageEntry {
  file: string
  title: string
  finalUrl: string
  frames: Array<{ url: string; file: string }>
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
}

export const normalizeCaptureUrl = (u: string): string => (u || '').split('#')[0].replace(/\/+$/, '')
const hash = (s: string): string => createHash('sha1').update(s).digest('hex').slice(0, 16)

/**
 * What the live layout hid (marked by capture-page.js, since stylesheets don't travel with the DOM),
 * restyled so text extraction on the copy sees what the student's browser showed.
 */
const HIDDEN_MARK_CSS =
  '<style data-af-replay>[data-af-h="n"]{display:none!important}[data-af-h="v"]{visibility:hidden!important}' +
  '[data-af-h="s"]{position:absolute!important;width:1px!important;height:1px!important;overflow:hidden!important;clip:rect(0 0 0 0)!important;white-space:nowrap!important}</style>'

/** Drops scripts and inline handlers: the saved DOM is read as it was captured. */
export function inertCapturedHtml(html: string): string {
  const inert = html
    .replace(/<script\b[\s\S]*?<\/script>/gi, '')
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/<meta[^>]+http-equiv=["']?refresh[^>]*>/gi, '')
  if (!inert.includes('data-af-h=')) return inert
  // Document styles don't reach into shadow roots: each declarative root gets its own copy
  const withShadow = inert.replace(/(<template\b[^>]*\bshadowrootmode=[^>]*>)/gi, `$1${HIDDEN_MARK_CSS}`)
  return /<head\b[^>]*>/i.test(withShadow)
    ? withShadow.replace(/<head\b[^>]*>/i, (m) => `${m}${HIDDEN_MARK_CSS}`)
    : `${HIDDEN_MARK_CSS}${withShadow}`
}

export class CourseCaptureStore {
  readonly index: CaptureIndex

  constructor(
    readonly dir: string,
    init?: { course: string; courseUrl: string; assignments: CapturedAssignment[] }
  ) {
    const indexPath = join(dir, 'capture.json')
    if (init) {
      mkdirSync(join(dir, 'files'), { recursive: true, mode: 0o700 })
      const prev = existsSync(indexPath) ? (JSON.parse(readFileSync(indexPath, 'utf8')) as CaptureIndex) : null
      // Re-capturing adds to what's there (more coverage); assignments are replaced by the new list
      this.index = {
        version: 1,
        course: init.course,
        courseUrl: init.courseUrl,
        createdAt: new Date().toISOString(),
        assignments: init.assignments,
        pages: prev?.pages ?? {},
        aliases: prev?.aliases ?? {},
        acts: prev?.acts ?? {},
        fetchInTab: prev?.fetchInTab ?? {},
        fetchPublic: prev?.fetchPublic ?? {},
        live: prev?.live ?? {}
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
    writeFileSync(join(this.dir, 'capture.json'), JSON.stringify(this.index), { mode: 0o600 })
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
    for (const map of [this.index.pages, this.index.aliases, this.index.acts] as Array<Record<string, unknown>>) {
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

  writeFile(content: string): string {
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
    let page: { url?: string; title?: string; html?: string; frames?: Array<{ url?: string; html?: string | null }> }
    try {
      page = JSON.parse(serialized)
    } catch {
      return null
    }
    if (!page.html) return null
    const finalUrl = normalizeCaptureUrl(page.url || requestedUrl)
    const key = stateKey ?? this.scoped(finalUrl)
    const frames = (page.frames || [])
      .filter((f) => f.url && f.html && /^https?:/i.test(f.url))
      .map((f) => ({ url: normalizeCaptureUrl(f.url as string), file: this.writeFile(f.html as string) }))
    this.index.pages[key] = { file: this.writeFile(page.html), title: page.title || '', finalUrl, frames }
    if (!stateKey) this.index.aliases[this.scoped(normalizeCaptureUrl(requestedUrl))] = key
    return key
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

export const actKey = (pageKey: string, js: string): string => `${pageKey}#act:${hash(js)}`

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
    read: (tab, js) => inner.read(tab, js),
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
}): GroundingBrowser & { closeAll(): void } {
  const { store, makeWindow, setServing, misses } = params
  const tabs = new Map<string, { win: ReplayWindow; key: string }>()
  let seq = 0

  const show = async (tabIdStr: string, key: string): Promise<BrowserTabTarget> => {
    const entry = store.index.pages[key]
    let t = tabs.get(tabIdStr)
    if (!t) {
      t = { win: makeWindow(), key }
      tabs.set(tabIdStr, t)
    }
    t.key = key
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
    if (!t) return ''
    const v = await t.win.run(js).catch(() => '')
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
