/**
 * End-of-task scorecard for live mission runs: builds the scorecard from the task's flight events
 * and final item state, logs one line per stage, records a `scorecard` flight event and saves
 * `.scorecard.json` beside the deliverable files. Diagnostic only — never throws into the runner.
 */
import { writeFileSync } from 'fs'
import { join } from 'path'
import type { AutoFillLogLevel, PortalMissionItem } from '@copilot/shared'
import { readDeliverableIntegrityReport } from '../portal/deliver/deliverable-engine'
import { buildTaskScorecard, formatScorecardLines, type FlightEventLike, type TaskScorecard } from './scorecard'

export const SCORECARD_FILE = '.scorecard.json'

/**
 * The flight events of one task, from the run's recent events: those from the task's start on (a
 * second of slack for the clock), and none from before another task's scorecard. Tasks run back to
 * back, so the last events of the task before (its built files, its integrity report) fall inside
 * that second: without the second cut a discussion run after a paper was scored as the paper
 * (seen live 2026-12-12). A task's own scorecard is recorded after this is read.
 */
export function eventsOfThisTask(events: FlightEventLike[], startedAt: number): FlightEventLike[] {
  const since = new Date(startedAt - 1000).toISOString()
  const recent = events.filter((e) => !e.ts || e.ts >= since)
  let cut = -1
  for (let i = recent.length - 1; i >= 0; i--) {
    if (recent[i].event === 'scorecard') {
      cut = i
      break
    }
  }
  return cut >= 0 ? recent.slice(cut + 1) : recent
}

export function reportTaskScorecard(params: {
  item: PortalMissionItem
  /** Task start (ms epoch): only flight events from this moment on belong to the task. */
  startedAt: number
  events: FlightEventLike[]
  log: (level: AutoFillLogLevel, message: string) => void
  record: (event: string, data: Record<string, unknown>) => void
  /** The mode the task actually ran in (the test-build floor may hold it below the item's choice). */
  completionMode?: PortalMissionItem['completionMode']
  /** Wall-clock of the task so far, from the telemetry tracker. */
  wallClockMs?: number
}): TaskScorecard | null {
  const { item, startedAt, events, log, record } = params
  // An aborted / skipped task has no outcome to score.
  if (item.status === 'pending' || item.status === 'skipped' || item.status === 'running') return null
  try {
    const taskEvents = eventsOfThisTask(events, startedAt)
    const folder = item.deliverable?.folderPath
    const card = buildTaskScorecard({
      title: item.title,
      course: item.course,
      dueLabel: item.dueLabel,
      completionMode: params.completionMode ?? item.completionMode,
      workLane: item.workLane,
      events: taskEvents,
      integrity: folder ? readDeliverableIntegrityReport(folder) : null,
      deliverable: item.deliverable ?? null,
      wallClockMs: params.wallClockMs,
      finalStatus: item.status,
      note: item.note,
      filledCount: item.filledCount,
      totalFields: item.totalFields
    })
    for (const line of formatScorecardLines(card)) log(line.level, line.text)
    record('scorecard', { title: item.title, verdict: card.verdict, lines: card.lines })
    if (folder) {
      try {
        writeFileSync(join(folder, SCORECARD_FILE), JSON.stringify(card, null, 2), 'utf8')
      } catch {
        // Folder gone or read-only: the log and flight event still carry the scorecard.
      }
    }
    return card
  } catch (err) {
    log('warn', `[Scorecard] could not be built: ${err instanceof Error ? err.message.slice(0, 120) : String(err).slice(0, 120)}`)
    return null
  }
}
