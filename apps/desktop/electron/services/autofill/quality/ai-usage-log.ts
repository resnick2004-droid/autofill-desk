/**
 * Every model call the app makes, one line each in `<userData>/ai-usage.jsonl`: when, what for,
 * which model, tokens and the cost they came to. Unlike the per-task ledger (task-telemetry.ts) it
 * is not tied to a checklist task, so the daily check, Study, the buttons and Stealth are in it too.
 * Holds numbers and short labels only: never prompt or reply text, page text or keys.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'fs'
import { dirname } from 'path'
import type { LlmUsageEvent } from '../llm-router'
import { PRICES_READ_ON, WEB_SEARCH_FREE_QUERIES_PER_MONTH, WEB_SEARCH_USD_PER_QUERY } from '../llm-pricing'

export interface AiUsageRecord {
  timestamp: string
  /** What the call was for: the eval's call purposes (answer, navigation, ranking …) plus `stealth`. */
  purpose: string
  provider: string
  model: string
  promptTokens: number
  cachedReadTokens: number
  completionTokens: number
  /** USD at the price table's rates (llm-pricing.ts), excluding the search fee. */
  costUsd: number
  searchQueries: number
  /** The checklist task running at the time, when there was one. */
  taskId?: string
  /** A repeated scan answered from a saved reply: no request, no cost. */
  fromCache?: true
  /** The model has no row in the price table, so `costUsd` is a guess. */
  priceUnknown?: true
  /** The provider sent back no token counts, so `costUsd` is 0 for a call that did cost something. */
  tokensMissing?: true
  usedBackup?: true
}

export function toAiUsageRecord(ev: LlmUsageEvent, purpose: string, taskId?: string, at: Date = new Date()): AiUsageRecord {
  const u = ev.usage
  return {
    timestamp: at.toISOString(),
    purpose,
    provider: ev.provider,
    model: ev.model,
    promptTokens: u.promptTokens || 0,
    cachedReadTokens: u.cachedReadTokens || 0,
    completionTokens: u.completionTokens || 0,
    costUsd: Number((u.estimatedCostUsd || 0).toFixed(6)),
    searchQueries: u.searchQueries || 0,
    ...(taskId ? { taskId } : {}),
    ...(ev.fromCache ? { fromCache: true as const } : {}),
    ...(!ev.priceKnown ? { priceUnknown: true as const } : {}),
    ...(!ev.fromCache && !u.promptTokens && !u.completionTokens ? { tokensMissing: true as const } : {}),
    ...(ev.usedBackup ? { usedBackup: true as const } : {})
  }
}

export class AiUsageLog {
  constructor(private readonly filePath: string | null) {}

  record(rec: AiUsageRecord): void {
    if (!this.filePath) return
    try {
      mkdirSync(dirname(this.filePath), { recursive: true })
      appendFileSync(this.filePath, `${JSON.stringify(rec)}\n`, 'utf8')
    } catch {
      // The meter must never fail a student's task
    }
  }
}

export function readAiUsage(filePath: string): AiUsageRecord[] {
  if (!filePath || !existsSync(filePath)) return []
  const out: AiUsageRecord[] = []
  for (const line of readFileSync(filePath, 'utf8').split('\n')) {
    if (!line.trim()) continue
    try {
      const r = JSON.parse(line) as AiUsageRecord
      if (r && typeof r.model === 'string' && typeof r.costUsd === 'number') out.push(r)
    } catch {
      // Skip a torn line
    }
  }
  return out
}

export interface AiUsageGroup {
  calls: number
  promptTokens: number
  completionTokens: number
  costUsd: number
}

export interface AiUsageSummary extends AiUsageGroup {
  /** Search fee beyond the monthly free allowance, over the months the records span. */
  searchFeeUsd: number
  totalUsd: number
  byPurpose: Record<string, AiUsageGroup>
  byModel: Record<string, AiUsageGroup>
  /** Calls whose cost is a guess or missing; a total with any is a floor or an estimate, not a bill. */
  unpricedCalls: number
  tokensMissingCalls: number
  priceTableReadOn: string
}

const empty = (): AiUsageGroup => ({ calls: 0, promptTokens: 0, completionTokens: 0, costUsd: 0 })
const add = (g: AiUsageGroup, r: AiUsageRecord): void => {
  g.calls += 1
  g.promptTokens += r.promptTokens
  g.completionTokens += r.completionTokens
  g.costUsd += r.costUsd
}

export function summarizeAiUsage(records: AiUsageRecord[]): AiUsageSummary {
  const total = empty()
  const byPurpose: Record<string, AiUsageGroup> = {}
  const byModel: Record<string, AiUsageGroup> = {}
  const searchesByMonth = new Map<string, number>()
  let unpricedCalls = 0
  let tokensMissingCalls = 0
  for (const r of records) {
    add(total, r)
    add((byPurpose[r.purpose] ??= empty()), r)
    add((byModel[r.model] ??= empty()), r)
    if (r.priceUnknown) unpricedCalls += 1
    if (r.tokensMissing) tokensMissingCalls += 1
    if (r.searchQueries) searchesByMonth.set(r.timestamp.slice(0, 7), (searchesByMonth.get(r.timestamp.slice(0, 7)) || 0) + r.searchQueries)
  }
  let searchFeeUsd = 0
  for (const n of searchesByMonth.values()) searchFeeUsd += Math.max(0, n - WEB_SEARCH_FREE_QUERIES_PER_MONTH) * WEB_SEARCH_USD_PER_QUERY
  return {
    ...total,
    searchFeeUsd,
    totalUsd: total.costUsd + searchFeeUsd,
    byPurpose,
    byModel,
    unpricedCalls,
    tokensMissingCalls,
    priceTableReadOn: PRICES_READ_ON
  }
}
