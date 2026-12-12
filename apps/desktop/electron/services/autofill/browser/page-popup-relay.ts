/**
 * A page's pop-up in the app's own browser, shown to the student (roadmap A4 part 2). Today's
 * transport reports alert/confirm/prompt and never answers; in a window that is not shown the
 * student has no box to click. This relay puts the pop-up on the status bar: which page asks (its
 * site), the page's own message (plain text, clipped) and the buttons that kind of pop-up has.
 *
 * It ONLY shows and forgets. It holds no way to answer: the student's click goes from the status
 * bar's button through its IPC handler (electron/ipc/page-popup-ipc.ts), which alone holds the
 * function that passes an answer on (`claimStudentPopupAnswer`, browser/transport-owned.ts). No
 * timer, default or mode answers anything (`executionPolicy(...).answerPagePopups` is false for
 * every mode). A leave-page prompt is not shown here: the page is kept, as before.
 */
import type { PagePopupPrompt } from '@copilot/shared'
import type { OwnedPageDialogInfo } from './transport-owned'

const MESSAGE_MAX = 180

/** The page's own message as plain text on one line, clipped. Pure. */
export function popupMessageText(message: string): string {
  // control characters out (the message is shown as text, never as markup)
  // eslint-disable-next-line no-control-regex
  const flat = String(message ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()
  return flat.length > MESSAGE_MAX ? `${flat.slice(0, MESSAGE_MAX - 1).trimEnd()}…` : flat
}

/** The asking page's site (host name, without "www."), '' when it has none. Pure. */
export function popupSite(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./i, '')
  } catch {
    return ''
  }
}

interface Waiting {
  id: string
  kind: PagePopupPrompt['kind']
  site: string
  message: string
  tabId: string
}

export interface PagePopupRelay {
  /** A pop-up opened (from onOwnedPageDialog) */
  opened(info: Pick<OwnedPageDialogInfo, 'popupId' | 'type' | 'message' | 'url' | 'target'>): void
  /** A pop-up closed: answered by the student, or its window went away */
  closed(popupId: string): void
  /** What the status bar shows now (the oldest waiting pop-up), or null */
  current(): PagePopupPrompt | null
  /** Ids of every pop-up waiting, oldest first */
  waitingIds(): string[]
}

export function createPagePopupRelay(deps: {
  show: (prompt: PagePopupPrompt | null) => void
  onLog?: (level: 'info' | 'warn', msg: string) => void
}): PagePopupRelay {
  const waiting: Waiting[] = []
  const current = (): PagePopupPrompt | null => {
    const w = waiting[0]
    return w ? { id: w.id, kind: w.kind, site: w.site, message: w.message, more: waiting.length - 1 } : null
  }
  const publish = (): void => {
    try {
      deps.show(current())
    } catch {
      // showing is best effort; nothing is answered either way
    }
  }
  return {
    opened(info) {
      const type = info.type
      if (type !== 'alert' && type !== 'confirm' && type !== 'prompt') return
      if (waiting.some((w) => w.id === info.popupId)) return
      const site = popupSite(info.url) || popupSite(info.target.url)
      waiting.push({ id: info.popupId, kind: type, site, message: popupMessageText(info.message), tabId: info.target.tabId })
      deps.onLog?.('warn', `[Browser] A page on ${site || 'a site'} is asking you something (${type}) — shown on the status bar; work on that page waits for your answer.`)
      publish()
    },
    closed(popupId) {
      const i = waiting.findIndex((w) => w.id === popupId)
      if (i < 0) return
      waiting.splice(i, 1)
      publish()
    },
    current,
    waitingIds: () => waiting.map((w) => w.id)
  }
}
