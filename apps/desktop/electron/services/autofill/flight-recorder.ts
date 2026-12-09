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

export type FailureBucket = 'A-wrapper' | 'B-model' | 'C-math-format' | 'D-dom-submit'

export interface FailureDiagnosis {
  bucket: FailureBucket
  reason: string
}

/**
 * Deterministic Root-Cause Classifier (Separates Wrapper/Product Bugs from LLM Quality):
 * - A-wrapper:     Missing figure/table/context or field never included in LLM payload
 * - D-dom-submit:  Solver returned the expected answer, but browser fill/dirty-tracker/submit dropped it
 * - C-math-format: Solver returned a numeric value within rounding/unit/mental-math distance or bad calcExpr
 * - B-model:       Clean context + figure delivered & submitted properly, yet model reasoned incorrectly
 */
export function classifyFailureBucket(input: {
  payloadHadField: boolean
  expectedFigureAttached: boolean
  solverValue: string
  submittedValue: string
  expectedValue: string
  solverMatchesExpected: boolean
  calcExprProvided?: boolean
  submitRejectedClean?: boolean
}): FailureDiagnosis {
  if (!input.payloadHadField) {
    return { bucket: 'A-wrapper', reason: 'Field was never extracted or was clipped out of the LLM payload.' }
  }
  if (!input.expectedFigureAttached) {
    return { bucket: 'A-wrapper', reason: 'Required chart/figure image failed to attach to the LLM payload.' }
  }
  if (input.submitRejectedClean || (input.solverMatchesExpected && input.submittedValue !== input.solverValue)) {
    return {
      bucket: 'D-dom-submit',
      reason: 'Solver returned the correct answer, but DOM fill/dirty-tracker/submit did not persist it.'
    }
  }
  const sNum = Number(input.solverValue.replace(/[$,%\s]/g, ''))
  const eNum = Number(input.expectedValue.replace(/[$,%\s]/g, ''))
  if (Number.isFinite(sNum) && Number.isFinite(eNum)) {
    if (Math.abs(sNum - eNum) <= Math.max(0.05, Math.abs(eNum) * 0.02)) {
      return {
        bucket: 'C-math-format',
        reason: `Numeric answer "${input.solverValue}" is close to "${input.expectedValue}" (rounding/precision/format mismatch).`
      }
    }
    if (!input.calcExprProvided) {
      return {
        bucket: 'C-math-format',
        reason: `Numeric answer "${input.solverValue}" computed mentally without calcExpr (expected "${input.expectedValue}").`
      }
    }
  }
  return {
    bucket: 'B-model',
    reason: `Clean context delivered & submitted ("${input.submittedValue || input.solverValue}"), but model chose wrong answer (expected "${input.expectedValue}").`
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

