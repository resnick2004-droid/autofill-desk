/**
 * The action log: one line for every decision the portal action gate makes (allowed or refused), so
 * the student, and a bug report, can read what the app did or declined to do on a portal and why.
 *
 * Distinct from the flight recorder (a developer trace of one run): this log is written by the gate
 * itself (portal/safety/action-gate.ts), so a path cannot act without leaving a line. It holds no
 * page text and no session token: a label is cut to 60 characters (AGENTS.md hard limit 3) and an
 * address keeps its origin and path only.
 *
 * No Electron import: the controller points it at a folder (`configureActionLog`) and the tests at a
 * scratch one. Until configured it keeps the last entries in memory only.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync } from 'fs'
import { join } from 'path'

export type ActionOutcome = 'allowed' | 'refused'

export interface ActionLogEntry {
  ts: string
  /** What was asked: a click, a typed answer, a question's submit, the final submit, a screen input. */
  action: string
  /** Which code path asked (mission, quick-fill, screenshot, sweep, …). */
  path: string
  /** The step inside the path ("before-solve", "after-submit", …), when it has one. */
  stage?: string
  mode: string
  outcome: ActionOutcome
  /** Why, in the gate's plain words. */
  reason: string
  /** The control's label, at most 60 characters. */
  label?: string
  /** What the classifier made of the control. */
  effect?: string
  taskId?: string
  taskTitle?: string
  /** Origin and path only. */
  url?: string
}

export interface ActionLogQuery {
  taskId?: string
  outcome?: ActionOutcome
  /** Newest first; default 100, at most 500. */
  limit?: number
}

const MAX_MEMORY = 500
const MAX_FILE_BYTES = 2_000_000
const FILE_NAME = 'actions.jsonl'

let dir: string | null = null
let memory: ActionLogEntry[] = []

/** Points the log at a folder (the controller at start). null: memory only. */
export function configureActionLog(folder: string | null): void {
  dir = folder
  memory = []
}

function cut(s: string | undefined, max: number): string | undefined {
  if (!s) return undefined
  const flat = String(s).replace(/\s+/g, ' ').trim()
  return flat.length > max ? flat.slice(0, max) : flat
}

function redactedAddress(raw: string | undefined): string | undefined {
  if (!raw) return undefined
  try {
    const u = new URL(raw)
    return `${u.origin}${u.pathname}`
  } catch {
    return raw.split(/[?#]/)[0].slice(0, 200)
  }
}

function filePath(): string | null {
  return dir ? join(dir, FILE_NAME) : null
}

export function recordAction(entry: Omit<ActionLogEntry, 'ts'>): ActionLogEntry {
  const full: ActionLogEntry = {
    ts: new Date().toISOString(),
    ...entry,
    reason: cut(entry.reason, 300) ?? '',
    ...(entry.label ? { label: cut(entry.label, 60) } : {}),
    ...(entry.url ? { url: redactedAddress(entry.url) } : {})
  }
  memory.push(full)
  if (memory.length > MAX_MEMORY) memory = memory.slice(-MAX_MEMORY)
  const file = filePath()
  if (file) {
    try {
      if (!existsSync(dir!)) mkdirSync(dir!, { recursive: true })
      // One generation of history: past the size cap the file is kept as .1 and a new one starts
      if (existsSync(file) && statSync(file).size > MAX_FILE_BYTES) renameSync(file, `${file}.1`)
      appendFileSync(file, `${JSON.stringify(full)}\n`, 'utf8')
    } catch {
      // A log that cannot be written never stops or changes the action it describes
    }
  }
  return full
}

/** The entries newest first. Reads the file when one is configured, else the in-memory tail. */
export function readActionLog(query: ActionLogQuery = {}): ActionLogEntry[] {
  const limit = Math.max(1, Math.min(500, Math.floor(query.limit ?? 100)))
  let all: ActionLogEntry[] = memory
  const file = filePath()
  if (file && existsSync(file)) {
    try {
      // A line cut short by a crash is skipped; the lines around it are still read
      all = []
      for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
        if (!line) continue
        try {
          all.push(JSON.parse(line) as ActionLogEntry)
        } catch {
          // torn line
        }
      }
    } catch {
      all = memory
    }
  }
  return all
    .filter((e) => (!query.taskId || e.taskId === query.taskId) && (!query.outcome || e.outcome === query.outcome))
    .slice(-limit)
    .reverse()
}

/** The query as the IPC handler receives it (untrusted). */
export function parseActionLogQuery(v: unknown): ActionLogQuery {
  const q = v && typeof v === 'object' ? (v as Record<string, unknown>) : {}
  return {
    ...(typeof q.taskId === 'string' && q.taskId ? { taskId: q.taskId } : {}),
    ...(q.outcome === 'allowed' || q.outcome === 'refused' ? { outcome: q.outcome } : {}),
    ...(typeof q.limit === 'number' && Number.isFinite(q.limit) ? { limit: q.limit } : {})
  }
}
