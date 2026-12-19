/**
 * Where the Course Model keeps its records: one folder, `<userData>/course-model/`, or memory only.
 * Every part of the model (the saved tree, the sources, the concepts, the course routes, the portals)
 * reads and writes through this one seam, so there is one layout, one atomic write and one place that
 * knows the folder. Paths are relative to the model's folder and use `/`.
 *
 *   course-model/<courseKey>/tree.json          the course as a tree (portal/course/course-source.ts)
 *   course-model/<courseKey>/items/<sha1>.json  one tree item's content, read whole
 *   course-model/<courseKey>/sources.json       sources read outside the tree (pages, emails, student files, calendar)
 *   course-model/<courseKey>/model.json         units, objectives, concepts, links, notes
 *   course-model/routes.json                    where each class's work lives (the student's own layout)
 *   course-model/portals.json                   what is learned per school site
 *
 * No `electron` import: the caller passes the base folder, so tests run without the app. `null` keeps
 * everything in memory (benchmark replays must never touch the student's saved course material).
 */
import { existsSync, readdirSync, rmSync } from 'fs'
import { join } from 'path'
import { readJsonFile, writeJsonAtomic } from '../../storage/json-file'

export const COURSE_MODEL_DIR = 'course-model'

export interface CourseFiles {
  /** Absolute folder of the model, or null when it lives in memory only. */
  readonly dir: string | null
  /** The parsed file, or null when missing or damaged. Never throws. */
  read(rel: string): unknown
  /** Atomic write; false on failure. Never throws. */
  write(rel: string, data: unknown, o?: { pretty?: boolean }): boolean
  /** Removes a file or a folder with everything in it. Never throws. */
  remove(rel: string): void
  /** Names directly inside a folder; [] when it is missing. */
  list(rel: string): string[]
}

class DiskFiles implements CourseFiles {
  readonly dir: string
  constructor(baseDir: string) {
    this.dir = join(baseDir, COURSE_MODEL_DIR)
  }
  read(rel: string): unknown {
    return readJsonFile(join(this.dir, rel))
  }
  write(rel: string, data: unknown, o: { pretty?: boolean } = {}): boolean {
    // Course text is the student's private coursework: owner-only, as the stores it replaces were
    return writeJsonAtomic(join(this.dir, rel), data, { pretty: o.pretty, mode: 0o600 })
  }
  remove(rel: string): void {
    try {
      rmSync(join(this.dir, rel), { recursive: true, force: true })
    } catch {
      /* already gone or not removable: nothing saved is trusted more than before */
    }
  }
  list(rel: string): string[] {
    try {
      const folder = rel ? join(this.dir, rel) : this.dir
      return existsSync(folder) ? readdirSync(folder) : []
    } catch {
      return []
    }
  }
}

class MemoryFiles implements CourseFiles {
  readonly dir = null
  private readonly files = new Map<string, string>()
  read(rel: string): unknown {
    const v = this.files.get(rel)
    return v === undefined ? null : (JSON.parse(v) as unknown)
  }
  write(rel: string, data: unknown): boolean {
    this.files.set(rel, JSON.stringify(data))
    return true
  }
  remove(rel: string): void {
    for (const k of [...this.files.keys()]) if (k === rel || k.startsWith(`${rel}/`)) this.files.delete(k)
  }
  list(rel: string): string[] {
    const prefix = rel ? `${rel}/` : ''
    return [...new Set([...this.files.keys()].filter((k) => k.startsWith(prefix)).map((k) => k.slice(prefix.length).split('/')[0]))]
  }
}

export function createCourseFiles(baseDir: string | null): CourseFiles {
  return baseDir === null ? new MemoryFiles() : new DiskFiles(baseDir)
}
