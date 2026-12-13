/**
 * Page pop-ups that freeze a tab ("Leave site? Changes you made may not be saved", alert/confirm
 * boxes such as "Start this quiz?"). While one is open the browser runs no script in that tab, so
 * every step there would wait out its timeout. Universal on every LMS and external tool.
 *
 *  - Prevent: text the app writes is marked (`data-af-written`, browser/dom-writer.ts); a tab still
 *    holding that unsaved text is never navigated or reloaded (UnsavedAppWorkError) — the filled
 *    Review First page stays as it is for the student.
 *  - Detect: a script timeout in a tab whose browser still answers plain questions (title/loading)
 *    but not a one-line script means the page is frozen by a pop-up → PageDialogBlockedError, and
 *    further calls to that tab fail fast instead of each waiting 15 s.
 *  - Never answer the pop-up: "Leave" can discard the student's own typing and "OK" can start or
 *    submit something. The student is told what to click.
 */
import { PAGE_OPEN_MODAL_DIALOG, PAGE_UNSAVED_APP_WORK } from './page-bundle.generated'
import { pageScriptCall } from './page-script-call'

export class PageDialogBlockedError extends Error {
  readonly tabTitle: string
  /** 'browser': the pop-up is in the student's own browser; 'status-bar': AutoFill Desk shows it */
  readonly answeredOn: 'browser' | 'status-bar'
  constructor(tabTitle: string, answeredOn: 'browser' | 'status-bar' = 'browser') {
    super(answeredOn === 'status-bar' ? statusBarPopupMessage(tabTitle) : pageDialogMessage(tabTitle))
    this.name = 'PageDialogBlockedError'
    this.tabTitle = tabTitle
    this.answeredOn = answeredOn
  }
}

export class UnsavedAppWorkError extends Error {
  readonly tabTitle: string
  readonly writtenCount: number
  constructor(tabTitle: string, writtenCount: number) {
    super(
      `The "${shortTitle(tabTitle)}" tab still holds ${writtenCount} unsaved box(es) AutoFill filled for your review — it was left open instead of being reloaded or navigated away (that would discard them).`
    )
    this.name = 'UnsavedAppWorkError'
    this.tabTitle = tabTitle
    this.writtenCount = writtenCount
  }
}

function shortTitle(title: string): string {
  const t = (title || 'this').replace(/\s+/g, ' ').trim()
  return t.length > 60 ? `${t.slice(0, 57)}…` : t
}

/** Plain status text for a frozen tab: what happened and what the student clicks. Pure. */
export function pageDialogMessage(tabTitle: string): string {
  return `The "${shortTitle(tabTitle)}" tab is showing a pop-up (for example "Leave site?") and is paused until it's answered. Click Leave or Cancel there yourself, then run the task again — AutoFill never answers these for you.`
}

/** Plain status text when a page in AutoFill Desk's browser asks something and nobody answered yet. Pure. */
export function statusBarPopupMessage(tabTitle: string): string {
  return `The "${shortTitle(tabTitle)}" page is asking you something (shown on the status bar) and is paused until you answer. Answer it there, then run the task again — AutoFill never answers these for you.`
}

/** True when an osascript call was killed by our timeout or hit an AppleEvent timeout. Pure. */
export function isScriptTimeout(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const e = error as { killed?: boolean; signal?: string; message?: string; code?: unknown }
  if (e.killed || e.signal === 'SIGTERM') return true
  const msg = String(e.message || '')
  return /-1712|timed out|ETIMEDOUT/i.test(msg)
}

/**
 * Classifies a tab after a script timeout from two quick probes (pure, for testing):
 * the browser answered a plain property query, but a one-line script still timed out → frozen
 * by a pop-up. Anything else (browser not answering, script answered) is not a pop-up.
 */
export function classifyFrozenTab(probe: { propertyAnswered: boolean; scriptAnswered: boolean }): 'dialog' | 'not-dialog' {
  return probe.propertyAnswered && !probe.scriptAnswered ? 'dialog' : 'not-dialog'
}

const FROZEN_TTL_MS = 30_000
const frozenTabs = new Map<string, { until: number; title: string }>()

type ProtectedTabListener = (info: { tabTitle: string; writtenCount: number; action: 'new-tab' | 'skipped' }) => void
let protectedTabListener: ProtectedTabListener | null = null

/** The controller logs when a tab was left alone because it holds the app's unsaved work. */
export function onUnsavedWorkProtected(listener: ProtectedTabListener | null): void {
  protectedTabListener = listener
}

export function notifyUnsavedWorkProtected(info: { tabTitle: string; writtenCount: number; action: 'new-tab' | 'skipped' }): void {
  try {
    protectedTabListener?.(info)
  } catch {
    // logging only
  }
}

export function tabKey(t: { appName: string; windowId: string; tabId: string }): string {
  return `${t.appName}|${t.windowId}|${t.tabId}`
}

export function markTabFrozen(key: string, title: string, now = Date.now()): void {
  frozenTabs.set(key, { until: now + FROZEN_TTL_MS, title })
}

/** The tab's title if it was found frozen in the last 30 s (calls fail fast meanwhile). */
export function frozenTabTitle(key: string, now = Date.now()): string | null {
  const hit = frozenTabs.get(key)
  if (!hit) return null
  if (hit.until < now) {
    frozenTabs.delete(key)
    return null
  }
  return hit.title
}

export function clearFrozenTab(key: string): void {
  frozenTabs.delete(key)
}

/**
 * Counts boxes the app wrote that still hold text (light DOM, shadow roots, same-origin frames).
 * A page that was submitted/posted has navigated away, so anything left is unsaved.
 */
export function buildUnsavedAppWorkScript(): string {
  return pageScriptCall(PAGE_UNSAVED_APP_WORK)
}

/**
 * A dialog the PAGE has opened over itself (not the browser's pop-up above): a modal `<dialog>` or
 * an element with the dialog role that declares itself modal, shown. Read by structure, in any
 * language (page-scripts/src/browser/modal-dialog.ts). What is behind it cannot be reached until
 * the student answers it; the app never answers it (one of its answers can discard text the
 * student has not sent).
 */
export function buildOpenModalDialogScript(): string {
  return pageScriptCall(PAGE_OPEN_MODAL_DIALOG)
}

export interface OpenModalDialog {
  open: boolean
  /** The dialog's own name as the page gives it, cut short; '' when it has none. */
  label: string
}

export function parseOpenModalDialog(raw: unknown): OpenModalDialog {
  try {
    const v = JSON.parse(String(raw)) as { open?: unknown; label?: unknown }
    return { open: v.open === true, label: typeof v.label === 'string' ? v.label.replace(/\s+/g, ' ').trim().slice(0, 80) : '' }
  } catch {
    return { open: false, label: '' }
  }
}

