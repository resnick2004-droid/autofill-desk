/**
 * Hygiene for the Course Model's page reads. `tree.json` and `items/` under `course-model/<key>/`
 * are re-readable from the portal, so they age out and are capped in size, oldest first; `model.json`
 * and `sources.json` hold the student's notes, stars and saved source text and are never deleted here.
 */
import { existsSync, lstatSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { COURSE_MODEL_DIR } from './course-files'

const MS_PER_DAY = 86_400_000
export const COURSE_READS_MAX_AGE_DAYS = 120
export const COURSE_READS_MAX_BYTES = 250 * 1024 * 1024

export interface PruneCourseReadsOptions {
  userDataDir: string
  maxAgeDays?: number
  maxBytes?: number
  nowMs?: number
  dryRun?: boolean
}

export interface PrunedCourseRead {
  path: string
  bytes: number
  reason: 'age' | 'size'
}

function sizeOf(path: string): number {
  const st = lstatSync(path)
  if (st.isSymbolicLink()) return 0
  if (!st.isDirectory()) return st.size
  return readdirSync(path).reduce((sum, name) => sum + sizeOf(join(path, name)), 0)
}

/** What was removed (or would be, under dryRun): old reads first, then the oldest until the rest fits the byte cap. */
export function pruneCourseReads(opts: PruneCourseReadsOptions): PrunedCourseRead[] {
  const root = join(opts.userDataDir, COURSE_MODEL_DIR)
  const nowMs = opts.nowMs ?? Date.now()
  const cutoff = nowMs - (opts.maxAgeDays ?? COURSE_READS_MAX_AGE_DAYS) * MS_PER_DAY
  const maxBytes = opts.maxBytes ?? COURSE_READS_MAX_BYTES
  const removed: PrunedCourseRead[] = []
  if (!existsSync(root)) return removed

  const reads: Array<{ path: string; bytes: number; mtimeMs: number }> = []
  for (const key of readdirSync(root)) {
    try {
      const dir = join(root, key)
      if (!lstatSync(dir).isDirectory()) continue
      for (const name of ['tree.json', 'items']) {
        const path = join(dir, name)
        if (!existsSync(path)) continue
        const st = lstatSync(path)
        if (st.isSymbolicLink()) continue
        reads.push({ path, bytes: sizeOf(path), mtimeMs: st.mtimeMs })
      }
    } catch {
      /* one unreadable course never stops the pass */
    }
  }
  reads.sort((a, b) => a.mtimeMs - b.mtimeMs || a.path.localeCompare(b.path))
  let total = reads.reduce((sum, r) => sum + r.bytes, 0)
  for (const r of reads) {
    const reason = r.mtimeMs < cutoff ? 'age' : total > maxBytes ? 'size' : null
    if (!reason) continue
    total -= r.bytes
    if (!opts.dryRun) rmSync(r.path, { recursive: true, force: true })
    removed.push({ path: r.path, bytes: r.bytes, reason })
  }
  return removed
}
