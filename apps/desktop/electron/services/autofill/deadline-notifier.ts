/**
 * In-house local Deadline Notifier (`electron/services/autofill/deadline-notifier.ts`).
 *
 * Uses Electron's native OS Notification API (zero network, zero external calendar sync) to
 * alert the student 24 hours and 3 hours before an unstarted assignment is due. Deduplicates per
 * `(itemId, window)` so each deadline fires at most once per window, and clicking a notification
 * brings AutoFill Desk straight to Today.
 */
import { Notification } from 'electron'
import { isTaskFinished, type PortalMissionItem, type PortalMissionPlan } from '@copilot/shared'
import { isEvalMode } from './eval/eval-mode'

export type ReminderWindow = '24h' | '3h'

export interface PendingDeadlineNotification {
  key: string
  item: PortalMissionItem
  window: ReminderWindow
  title: string
  body: string
}

const HOUR_MS = 3_600_000
const CHECK_INTERVAL_MS = 15 * 60_000

/**
 * Pure selector for due notifications: picks open tasks due within 24h or 3h that have not yet
 * been notified for that window.
 */
export function pickDueNotifications(
  items: readonly PortalMissionItem[],
  nowMs: number,
  notifiedKeys: ReadonlySet<string>
): PendingDeadlineNotification[] {
  const out: PendingDeadlineNotification[] = []
  for (const item of items) {
    if (item.bucket !== 'task' || isTaskFinished(item)) continue
    if (!item.dueAt) continue
    const dueMs = Date.parse(item.dueAt)
    if (!Number.isFinite(dueMs)) continue
    const remaining = dueMs - nowMs
    if (remaining <= 0 || remaining > 24 * HOUR_MS) continue

    const window: ReminderWindow = remaining <= 3 * HOUR_MS ? '3h' : '24h'
    const key = `${item.id}:${window}`
    if (notifiedKeys.has(key)) continue

    const hrs = Math.max(1, Math.round(remaining / HOUR_MS))
    const title =
      window === '3h'
        ? `Due soon (${hrs}h): ${item.title}`
        : `Due tomorrow: ${item.title}`
    const body = `${item.course}${item.dueLabel ? ` · ${item.dueLabel}` : ''} — open AutoFill Desk to start.`
    out.push({ key, item, window, title, body })
  }
  return out
}

export class DeadlineNotifier {
  private readonly notified = new Set<string>()
  private timer: ReturnType<typeof setInterval> | null = null

  constructor(
    private readonly deps: {
      isEnabled: () => boolean
      getMission: () => PortalMissionPlan | null
      onOpenApp: () => void
    }
  ) {}

  start(): void {
    if (this.timer || isEvalMode()) return
    this.timer = setInterval(() => this.tick(), CHECK_INTERVAL_MS)
    this.timer.unref?.()
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
  }

  tick(nowMs = Date.now()): number {
    if (isEvalMode() || !this.deps.isEnabled()) return 0
    const mission = this.deps.getMission()
    if (!mission || mission.items.length === 0) return 0
    if (!Notification.isSupported()) return 0

    const pending = pickDueNotifications(mission.items, nowMs, this.notified).slice(0, 3)
    for (const p of pending) {
      this.notified.add(p.key)
      try {
        const n = new Notification({ title: p.title, body: p.body, silent: false })
        n.on('click', () => this.deps.onOpenApp())
        n.show()
      } catch {
        // Non-fatal if OS suppresses notifications
      }
    }
    return pending.length
  }
}

