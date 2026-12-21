/**
 * Flywheel-Ready Local Task Telemetry Ledger (`<userData>/task-telemetry.jsonl`).
 *
 * Records sanitized, zero-PII per-task efficiency & quality metrics (LLM call count, prompt/cached/
 * completion tokens, USD cost, cache savings, wall-clock duration, visual theme, genre blueprint,
 * local prose lint score, and whether the student refined the output). Never stores student prose,
 * credentials, or assignment page text.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'fs'
import { dirname } from 'path'
import type { LlmUsageEvent } from '../llm-router'

export interface TaskTelemetryRecord {
  timestamp: string
  taskId: string
  course: string
  taskType: string
  outcome: 'completed' | 'needs-review' | 'failed' | 'stopped'
  llmCalls: number
  promptTokens: number
  cachedReadTokens: number
  completionTokens: number
  estimatedCostUsd: number
  estimatedCacheSavingsUsd: number
  wallClockMs: number
  providersUsed: string[]
  modelsUsed: string[]
  deliverableKind?: string
  themeId?: string
  genreBlueprintId?: string
  proseLintScore?: number
  voiceActive?: boolean
  refinedByUser?: boolean
}

export interface TelemetryLedgerSummary {
  totalTasks: number
  completedTasks: number
  avgCostUsd: number
  totalCostUsd: number
  totalCacheSavingsUsd: number
  cacheHitRatio: number
  avgWallClockMs: number
  avgLlmCalls: number
  avgProseLintScore: number | null
  refinementRate: number
}

interface ActiveTaskSession {
  taskId: string
  course: string
  taskType: string
  startedAt: number
  llmCalls: number
  promptTokens: number
  cachedReadTokens: number
  completionTokens: number
  estimatedCostUsd: number
  estimatedCacheSavingsUsd: number
  providers: Set<string>
  models: Set<string>
  deliverableKind?: string
  themeId?: string
  genreBlueprintId?: string
  proseLintScore?: number
  voiceActive?: boolean
  refinedByUser?: boolean
}

export class TaskTelemetryTracker {
  private active: ActiveTaskSession | null = null

  constructor(private readonly filePath: string | null) {}

  startTask(meta: {
    taskId: string
    course: string
    taskType: string
    voiceActive?: boolean
  }): void {
    this.active = {
      taskId: meta.taskId,
      course: meta.course.slice(0, 80),
      taskType: meta.taskType.slice(0, 40),
      startedAt: Date.now(),
      llmCalls: 0,
      promptTokens: 0,
      cachedReadTokens: 0,
      completionTokens: 0,
      estimatedCostUsd: 0,
      estimatedCacheSavingsUsd: 0,
      providers: new Set(),
      models: new Set(),
      voiceActive: meta.voiceActive
    }
  }

  recordUsage(event: LlmUsageEvent): void {
    if (!this.active) return
    this.active.llmCalls += 1
    this.active.promptTokens += event.usage.promptTokens || 0
    this.active.cachedReadTokens += event.usage.cachedReadTokens || 0
    this.active.completionTokens += event.usage.completionTokens || 0
    this.active.estimatedCostUsd += event.usage.estimatedCostUsd || 0
    this.active.estimatedCacheSavingsUsd += event.estimatedCacheSavingsUsd || 0
    if (event.provider) this.active.providers.add(event.provider)
    if (event.model) this.active.models.add(event.model)
  }

  annotate(patch: {
    deliverableKind?: string
    themeId?: string
    genreBlueprintId?: string
    proseLintScore?: number
    refinedByUser?: boolean
  }): void {
    if (!this.active) return
    if (patch.deliverableKind !== undefined) this.active.deliverableKind = patch.deliverableKind
    if (patch.themeId !== undefined) this.active.themeId = patch.themeId
    if (patch.genreBlueprintId !== undefined) this.active.genreBlueprintId = patch.genreBlueprintId
    if (patch.proseLintScore !== undefined) this.active.proseLintScore = patch.proseLintScore
    if (patch.refinedByUser !== undefined) this.active.refinedByUser = patch.refinedByUser
  }

  activeTaskId(): string | null {
    return this.active?.taskId ?? null
  }

  /** Wall-clock of the active task so far (what `finishTask` will record), or null when none runs. */
  elapsedMs(): number | null {
    return this.active ? Math.max(0, Date.now() - this.active.startedAt) : null
  }

  finishTask(outcome: TaskTelemetryRecord['outcome']): TaskTelemetryRecord | null {
    if (!this.active) return null
    const s = this.active
    this.active = null

    const record: TaskTelemetryRecord = {
      timestamp: new Date().toISOString(),
      taskId: s.taskId,
      course: s.course,
      taskType: s.taskType,
      outcome,
      llmCalls: s.llmCalls,
      promptTokens: s.promptTokens,
      cachedReadTokens: s.cachedReadTokens,
      completionTokens: s.completionTokens,
      estimatedCostUsd: Number(s.estimatedCostUsd.toFixed(6)),
      estimatedCacheSavingsUsd: Number(s.estimatedCacheSavingsUsd.toFixed(6)),
      wallClockMs: Math.max(0, Date.now() - s.startedAt),
      providersUsed: [...s.providers],
      modelsUsed: [...s.models],
      ...(s.deliverableKind ? { deliverableKind: s.deliverableKind } : {}),
      ...(s.themeId ? { themeId: s.themeId } : {}),
      ...(s.genreBlueprintId ? { genreBlueprintId: s.genreBlueprintId } : {}),
      ...(typeof s.proseLintScore === 'number' ? { proseLintScore: s.proseLintScore } : {}),
      ...(typeof s.voiceActive === 'boolean' ? { voiceActive: s.voiceActive } : {}),
      ...(typeof s.refinedByUser === 'boolean' ? { refinedByUser: s.refinedByUser } : {})
    }

    if (this.filePath) {
      try {
        mkdirSync(dirname(this.filePath), { recursive: true })
        appendFileSync(this.filePath, `${JSON.stringify(record)}\n`, 'utf8')
      } catch {
        // Telemetry must never fail a student's task
      }
    }
    return record
  }
}

export function readRecentTelemetry(filePath: string, limit = 200): TaskTelemetryRecord[] {
  if (!filePath || !existsSync(filePath)) return []
  try {
    const lines = readFileSync(filePath, 'utf8')
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
    const slice = lines.slice(-limit)
    const out: TaskTelemetryRecord[] = []
    for (const line of slice) {
      try {
        const obj = JSON.parse(line) as TaskTelemetryRecord
        if (obj && typeof obj.taskId === 'string') out.push(obj)
      } catch {
        // Skip malformed line
      }
    }
    return out
  } catch {
    return []
  }
}

export function summarizeTelemetryLedger(records: TaskTelemetryRecord[]): TelemetryLedgerSummary {
  if (records.length === 0) {
    return {
      totalTasks: 0,
      completedTasks: 0,
      avgCostUsd: 0,
      totalCostUsd: 0,
      totalCacheSavingsUsd: 0,
      cacheHitRatio: 0,
      avgWallClockMs: 0,
      avgLlmCalls: 0,
      avgProseLintScore: null,
      refinementRate: 0
    }
  }

  let totalCost = 0
  let totalSavings = 0
  let totalPrompt = 0
  let totalCached = 0
  let totalMs = 0
  let totalCalls = 0
  let completed = 0
  let refined = 0
  let lintSum = 0
  let lintCount = 0

  for (const r of records) {
    totalCost += r.estimatedCostUsd || 0
    totalSavings += r.estimatedCacheSavingsUsd || 0
    totalPrompt += r.promptTokens || 0
    totalCached += r.cachedReadTokens || 0
    totalMs += r.wallClockMs || 0
    totalCalls += r.llmCalls || 0
    if (r.outcome === 'completed') completed += 1
    if (r.refinedByUser) refined += 1
    if (typeof r.proseLintScore === 'number') {
      lintSum += r.proseLintScore
      lintCount += 1
    }
  }

  return {
    totalTasks: records.length,
    completedTasks: completed,
    avgCostUsd: Number((totalCost / records.length).toFixed(6)),
    totalCostUsd: Number(totalCost.toFixed(6)),
    totalCacheSavingsUsd: Number(totalSavings.toFixed(6)),
    cacheHitRatio: totalPrompt > 0 ? Number((totalCached / totalPrompt).toFixed(3)) : 0,
    avgWallClockMs: Math.round(totalMs / records.length),
    avgLlmCalls: Number((totalCalls / records.length).toFixed(2)),
    avgProseLintScore: lintCount > 0 ? Number((lintSum / lintCount).toFixed(1)) : null,
    refinementRate: Number((refined / records.length).toFixed(3))
  }
}
