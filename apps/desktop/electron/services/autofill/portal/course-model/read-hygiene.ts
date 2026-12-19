/**
 * Hygiene for the Course Model's page reads. `tree.json` and `items/` under `course-model/<key>/`
 * are re-readable from the portal, so they age out; `model.json` and `sources.json` hold the
 * student's notes, stars and saved source text and are never deleted here.
 */
import { existsSync, lstatSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { COURSE_MODEL_DIR } from './course-files'

const MS_PER_DAY = 86_400_000
export const COURSE_READS_MAX_AGE_DAYS = 120

export interface PruneCourseReadsOptions {
  userDataDir: string
  maxAgeDays?: number
  nowMs?: number
  dryRun?: boolean
}

/** Returns the paths removed (or that would be removed under dryRun). */
export function pruneCourseReads(opts: PruneCourseReadsOptions): string[] {
  const root = join(opts.userDataDir, COURSE_MODEL_DIR)
  const cutoff = (opts.nowMs ?? Date.now()) - (opts.maxAgeDays ?? COURSE_READS_MAX_AGE_DAYS) * MS_PER_DAY
  const removed: string[] = []
  if (!existsSync(root)) return removed
  for (const key of readdirSync(root)) {
    const dir = join(root, key)
    try {
      if (!lstatSync(dir).isDirectory()) continue
      for (const name of ['tree.json', 'items']) {
        const target = join(dir, name)
        if (!existsSync(target)) continue
        const st = lstatSync(target)
        if (st.isSymbolicLink() || st.mtimeMs >= cutoff) continue
        if (!opts.dryRun) rmSync(target, { recursive: true, force: true })
        removed.push(target)
      }
    } catch {
      /* one unreadable course never stops the pass */
    }
  }
  return removed
}
