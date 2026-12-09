import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'fs'
import { join } from 'path'
import { app } from 'electron'

export interface FlightEvent {
  ts: string
  event: string
  [key: string]: unknown
}

/** Strip sensitive query parameters (e.g. UserPass, token, key, session) before writing to flight logs */
export function redactUrlForTrace(rawUrl: string): string {
  try {
    const u = new URL(rawUrl)
    return `${u.origin}${u.pathname}`
  } catch {
    return rawUrl.split('?')[0]
  }
}

/**
 * Structured JSONL Flight Recorder for Portal Autopilot runs.
 * Writes redacted step-by-step traces (question scores, solver finishReason, calcExpr evaluations,
 * figure counts, DOM fill verification) so autonomous test-fix cycles never guess blindly.
 */
export class FlightRecorder {
  private currentFile: string | null = null
  private recentEvents: FlightEvent[] = []

  private getLogDir(): string {
    const dir = join(app.getPath('userData'), 'flight-logs')
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
    return dir
  }

  startRun(label: string, meta?: Record<string, unknown>): string {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    const safeLabel = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 32)
    this.currentFile = join(this.getLogDir(), `run-${stamp}-${safeLabel || 'mission'}.jsonl`)
    this.recentEvents = []
    this.record('run_start', { label, ...meta })
    return this.currentFile
  }

  record(event: string, data?: Record<string, unknown>): void {
    const entry: FlightEvent = {
      ts: new Date().toISOString(),
      event,
      ...(data ?? {})
    }
    this.recentEvents.push(entry)
    if (this.recentEvents.length > 400) {
      this.recentEvents = this.recentEvents.slice(-400)
    }
    if (!this.currentFile) return
    try {
      appendFileSync(this.currentFile, `${JSON.stringify(entry)}\n`, 'utf8')
    } catch {
      // Non-fatal trace write error
    }
  }

  getLatestFile(): string | null {
    return this.currentFile
  }

  getRecentEvents(limit = 120): FlightEvent[] {
    return this.recentEvents.slice(-limit)
  }

  readFile(filePath: string): FlightEvent[] {
    try {
      if (!existsSync(filePath)) return []
      return readFileSync(filePath, 'utf8')
        .split(/\r?\n/)
        .filter(Boolean)
        .map((line) => JSON.parse(line) as FlightEvent)
    } catch {
      return []
    }
  }
}

