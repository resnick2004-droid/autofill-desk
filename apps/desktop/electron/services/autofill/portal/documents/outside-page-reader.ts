/**
 * Reads an outside page an assignment's instructions point at — a post board, a shared document, a
 * reading on the web (portal/course/course-source.ts `OutsidePageReader`; AGENTS.md, Generalization rule:
 * "Instructions that live off the assignment's own page" and "Content that renders only in a
 * visible tab").
 *
 * The ladder, each step only when the one before it gave too little:
 *   0. the address is a document (a file, a shared-document link): fetch it and read it whole;
 *   1. open the page in a background tab and read its text with the app's page reader;
 *   2. the text is thin and the page reports itself hidden: put the tab on screen, read again, put
 *      back what was in front (post boards and rich editors draw their content only when shown);
 *   3. still thin: read a picture of the visible page (one model request), when a reader is given;
 *   4. nothing readable: null — the caller reports it and, when the missing piece is the question
 *      itself, asks the student for it. Never a guess.
 *
 * No site is known here. Everything the ladder touches is injected, so it runs the same against the
 * student's browser, a recorder, or saved pages.
 */
import type { CourseLink, OutsidePageReader } from '../course/course-source'

export interface OutsidePageText {
  title: string
  /** The page's whole readable text. */
  text: string
  /** The page reports that it is not visible (`document.visibilityState`). */
  hidden: boolean
  /** A password box is on the page (a sign-in wall, not content). */
  signInWall: boolean
}

export interface OutsidePageReaderDeps<Tab> {
  /** Step 0. Returns the document's whole text, or null when the address is not a readable document. */
  readDocumentLink?(link: CourseLink, signal: AbortSignal): Promise<{ title: string; text: string } | null>
  /** Opens the address in a new background tab; null when it did not load. */
  open(url: string, signal: AbortSignal): Promise<Tab | null>
  readText(tab: Tab): Promise<OutsidePageText | null>
  /** Puts the tab on screen. Resolves to a function that puts back what was in front, or null if it could not. */
  show?(tab: Tab): Promise<(() => Promise<void>) | null>
  /** Reads the visible tab as a picture. One model request; null when nothing could be read. */
  readScreenshot?(tab: Tab, signal: AbortSignal): Promise<string | null>
  close(tab: Tab): Promise<void>
  wait(ms: number, signal: AbortSignal): Promise<void>
  onLog?: (level: 'info' | 'warn', msg: string) => void
}

export interface OutsidePageReaderOptions {
  /** Under this many characters a page counts as thin and the next step is tried. Default 1500. */
  thinChars?: number
  /** Under this many characters there is nothing worth passing on. Default 80. */
  minChars?: number
  /** Reads while waiting for the text to stop growing. Default 8. */
  settleTries?: number
  settleMs?: number
}

/** Host of an address for the log (never the path or the query). */
function hostOf(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return 'an outside page'
  }
}

export function createOutsidePageReader<Tab>(
  deps: OutsidePageReaderDeps<Tab>,
  opts: OutsidePageReaderOptions = {}
): OutsidePageReader {
  const thinChars = opts.thinChars ?? 1500
  const minChars = opts.minChars ?? 80
  const settleTries = opts.settleTries ?? 8
  const settleMs = opts.settleMs ?? 700
  const log = (level: 'info' | 'warn', msg: string): void => deps.onLog?.(level, msg)

  /** Reads until the text length is the same twice in a row (the page finished drawing). */
  const settle = async (tab: Tab, signal: AbortSignal): Promise<OutsidePageText | null> => {
    let last: OutsidePageText | null = null
    let sameFor = 0
    for (let i = 0; i < settleTries && !signal.aborted; i++) {
      const now = await deps.readText(tab).catch(() => null)
      if (now) {
        if (last && now.text.length === last.text.length && now.text.length > 0) sameFor++
        else sameFor = 0
        last = now
        if (sameFor >= 1 && now.text.length >= thinChars) break
        if (sameFor >= 2) break
      }
      await deps.wait(settleMs, signal)
    }
    return last
  }

  return async (link, signal, readOpts) => {
    const where = hostOf(link.href)
    if (signal.aborted) return null

    if (deps.readDocumentLink) {
      const doc = await deps.readDocumentLink(link, signal).catch(() => null)
      if (doc && doc.text.trim().length >= minChars) {
        log('info', `[Outside] read the document at ${where} (${doc.text.length} characters)`)
        return { title: doc.title || link.text, text: doc.text, how: 'text' }
      }
    }
    // Asked for the document only: no tab is opened for it
    if (readOpts?.documentOnly) return null

    const tab = await deps.open(link.href, signal).catch(() => null)
    if (!tab) {
      log('warn', `[Outside] ${where} did not open`)
      return null
    }
    let putBack: (() => Promise<void>) | null = null
    try {
      let page = await settle(tab, signal)
      if (page?.signInWall) {
        log('warn', `[Outside] ${where} asks for a sign-in — not read`)
        return null
      }
      let how: 'text' | 'visible-tab' | 'screenshot' = 'text'
      const len = (): number => page?.text.trim().length ?? 0

      if (len() < thinChars && deps.show && (page?.hidden ?? true) && !signal.aborted) {
        const before = len()
        putBack = await deps.show(tab).catch(() => null)
        if (putBack) {
          const shown = await settle(tab, signal)
          if (shown && shown.text.trim().length > before) {
            page = shown
            how = 'visible-tab'
            if (len() >= minChars) {
              log('info', `[Outside] ${where} drew its content only when shown (${before} → ${len()} characters)`)
            }
          }
        }
      }

      if (len() < thinChars && deps.readScreenshot && !signal.aborted) {
        if (!putBack && deps.show) putBack = await deps.show(tab).catch(() => null)
        const seen = await deps.readScreenshot(tab, signal).catch(() => null)
        if (seen && seen.trim().length > len()) {
          log('info', `[Outside] ${where} read from a picture of the page (${seen.trim().length} characters)`)
          return { title: page?.title || link.text, text: seen.trim(), how: 'screenshot' }
        }
      }

      if (len() < minChars) {
        log('warn', `[Outside] nothing readable at ${where}`)
        return null
      }
      if (how === 'text') log('info', `[Outside] read ${where} (${len()} characters)`)
      return { title: page!.title || link.text, text: page!.text.trim(), how }
    } finally {
      if (putBack) await putBack().catch(() => undefined)
      await deps.close(tab).catch(() => undefined)
    }
  }
}
