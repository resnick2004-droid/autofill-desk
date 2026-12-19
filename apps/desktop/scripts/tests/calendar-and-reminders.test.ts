/**
 * Regression suite for AutoFill Desk's Calendar tab grid (`src/autofill/calendar-model.ts`, fed by schedule-model.ts)
 * and local macOS Deadline Notifier (`electron/services/autofill/deadline-notifier.ts`).
 *
 * Zero network, zero API spend.
 */
import assert from 'node:assert/strict'
import type { PortalMissionItem } from '@copilot/shared'
import { buildDayStrip, buildMonthGrid, buildWeekGrid, courseAccentColor, toLocalDateKey } from '../../src/autofill/calendar-model'
import { buildUnifiedSchedule } from '../../src/autofill/schedule-model'
import { pickDueNotifications } from '../../electron/services/autofill/deadline-notifier'
import type { SuiteContext, TestSuite } from './suites'

function makeItem(overrides: Partial<PortalMissionItem>): PortalMissionItem {
  return {
    id: 'item-1',
    title: 'Problem Set 4',
    course: 'ECON-321-351',
    importance: 'standard',
    importanceReason: 'Due soon',
    bucket: 'task',
    itemType: 'Assignment',
    dueLabel: 'Dec 16, 11:59 PM',
    dueAt: '2026-12-16T23:59',
    summary: '',
    url: 'https://portal.school.edu/hw4',
    selected: true,
    completionMode: 'fill-and-review',
    status: 'pending',
    filledCount: 0,
    totalFields: 0,
    ...overrides
  }
}

export const suite: TestSuite = {
  name: 'calendar-and-reminders',
  async run(ctx: SuiteContext): Promise<void> {
    ctx.step?.('calendar local date bucketing & month/week grids')
    const now = new Date(2026, 11, 15, 18, 0, 0) // Dec 15, 2026 6:00 PM local
    const items: PortalMissionItem[] = [
      makeItem({ id: 'a', title: 'Overdue Quiz', dueAt: '2026-12-14T23:59', status: 'pending' }),
      makeItem({ id: 'b', title: 'Cengage HW 11', dueAt: '2026-12-16T23:59', status: 'pending' }),
      makeItem({ id: 'c', title: 'Finished Essay', dueAt: '2026-12-16T17:00', status: 'completed' }),
      makeItem({ id: 'd', title: 'Undated Reading', dueAt: undefined, dueLabel: '' })
    ]

    const schedule = buildUnifiedSchedule(items, null, now)
    assert.equal(toLocalDateKey(now), '2026-12-15')
    assert.equal(schedule.entries.find((e) => e.key === 'task:b')!.day, '2026-12-16')
    assert.deepEqual(schedule.undated.map((e) => e.key), ['task:d'])
    assert.equal(courseAccentColor('ECON-321-351'), courseAccentColor('econ-321-351'))

    const monthCells = buildMonthGrid(2026, 11, schedule.byDay, now)
    assert.ok(monthCells.length === 35 || monthCells.length === 42)
    const dec14 = monthCells.find((c) => c.key === '2026-12-14')!
    const dec15 = monthCells.find((c) => c.key === '2026-12-15')!
    const dec16 = monthCells.find((c) => c.key === '2026-12-16')!
    assert.equal(dec14.overdueCount, 1)
    assert.equal(dec15.isToday, true)
    assert.equal(dec16.entries.length, 2)
    assert.equal(dec16.openCount, 1)
    assert.equal(dec16.doneCount, 1)
    // Open entries sort before completed ones on the same day
    assert.equal(dec16.entries[0].task?.id, 'b')
    assert.equal(dec16.entries[1].task?.id, 'c')

    const weekCells = buildWeekGrid(now, schedule.byDay, now)
    assert.equal(weekCells.length, 7)
    assert.equal(weekCells.some((c) => c.key === '2026-12-15' && c.isToday), true)
    assert.equal(weekCells.some((c) => c.key === '2026-12-16' && c.openCount === 1), true)

    // Home's This Week strip starts today
    const strip = buildDayStrip(schedule.byDay, now)
    assert.equal(strip.length, 7)
    assert.equal(strip[0].key, '2026-12-15')
    assert.equal(strip[1].openCount, 1)

    ctx.step?.('deadline notifier 24h/3h windows & deduplication')
    const baseMs = Date.parse('2026-12-15T18:00:00')
    const notified = new Set<string>()
    const reminderItems: PortalMissionItem[] = [
      makeItem({ id: 'soon3', title: 'Quiz Due in 2h', dueAt: '2026-12-15T20:00:00', status: 'pending' }),
      makeItem({ id: 'soon24', title: 'Paper Due in 18h', dueAt: '2026-12-16T12:00:00', status: 'pending' }),
      makeItem({ id: 'far', title: 'Next Week Lab', dueAt: '2026-12-22T23:59:00', status: 'pending' }),
      makeItem({ id: 'done1', title: 'Already Done', dueAt: '2026-12-15T20:00:00', status: 'completed' })
    ]

    const first = pickDueNotifications(reminderItems, baseMs, notified)
    assert.equal(first.length, 2)
    assert.equal(first.find((n) => n.item.id === 'soon3')?.window, '3h')
    assert.equal(first.find((n) => n.item.id === 'soon24')?.window, '24h')

    // Marking notified prevents duplicate notifications in the same window
    for (const n of first) notified.add(n.key)
    const second = pickDueNotifications(reminderItems, baseMs + 15 * 60_000, notified)
    assert.equal(second.length, 0)
  }
}

