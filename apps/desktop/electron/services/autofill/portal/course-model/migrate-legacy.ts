/**
 * Brings the files of the four stores the Course Model replaced into the model, with nothing lost:
 *
 *   course-context.json            → <courseKey>/sources.json     (every source, merged by id)
 *   course-snapshots/<key>/        → <courseKey>/tree.json, items/
 *   course-knowledge/<key>.json    → <courseKey>/model.json       (concepts, notes, stars, source records)
 *   course-map.json                → routes.json
 *   campus-memory.json             → portals.json
 *
 * Rules: a record already in the model wins over the same record in an old file (a run that stopped
 * halfway is finished by the next one, never redone over newer work); an old file that cannot be read
 * is left where it is; the old files are moved to `course-model-legacy/` once everything of theirs is in
 * the model, never deleted. Runs when the model opens, and again changes nothing.
 */
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'fs'
import { join } from 'path'
import { courseKeyOf } from './tree-store'
import { COURSE_MODEL_DIR, createCourseFiles, type CourseFiles } from './course-files'
import type { CourseKnowledgeIndex } from './concept-types'
import type { CourseContextSnippet } from './source-store'

export const LEGACY_BACKUP_DIR = 'course-model-legacy'
export const MIGRATION_MARKER = '.migrated.json'

const OLD = {
  context: 'course-context.json',
  snapshots: 'course-snapshots',
  knowledge: 'course-knowledge',
  map: 'course-map.json',
  campus: 'campus-memory.json'
} as const

export interface LegacyMigrationReport {
  migrated: boolean
  sources: number
  treeFolders: number
  knowledgeCourses: number
  routes: number
  portals: number
  /** Old files that could not be read or written; they stay where they were. */
  problems: string[]
}

const EMPTY: LegacyMigrationReport = { migrated: false, sources: 0, treeFolders: 0, knowledgeCourses: 0, routes: 0, portals: 0, problems: [] }

function readOld(file: string, problems: string[]): unknown {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as unknown
  } catch {
    problems.push(`${file} could not be read`)
    return undefined
  }
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

export function migrateLegacyCourseFiles(baseDir: string): LegacyMigrationReport {
  const present = Object.values(OLD).filter((n) => existsSync(join(baseDir, n)))
  if (present.length === 0) return EMPTY
  const files: CourseFiles = createCourseFiles(baseDir)
  const report: LegacyMigrationReport = { ...EMPTY, problems: [] }
  const settled: string[] = []

  // ── sources
  if (present.includes(OLD.context)) {
    const parsed = readOld(join(baseDir, OLD.context), report.problems)
    if (isObj(parsed) && Array.isArray(parsed.snippets)) {
      const byFolder = new Map<string, CourseContextSnippet[]>()
      for (const s of parsed.snippets as CourseContextSnippet[]) {
        if (!s || typeof s.id !== 'string' || typeof s.title !== 'string' || typeof s.excerpt !== 'string') continue
        const folder = courseKeyOf(s.courseName || s.courseKey || 'General')
        byFolder.set(folder, [...(byFolder.get(folder) ?? []), s])
      }
      let ok = true
      for (const [folder, snippets] of byFolder) {
        const current = files.read(`${folder}/sources.json`)
        const have = isObj(current) && Array.isArray(current.snippets) ? (current.snippets as CourseContextSnippet[]) : []
        const ids = new Set(have.map((s) => s.id))
        const merged = [...have, ...snippets.filter((s) => !ids.has(s.id))]
        if (files.write(`${folder}/sources.json`, { version: 1, snippets: merged })) report.sources += snippets.length
        else ok = false
      }
      if (ok) settled.push(OLD.context)
      else report.problems.push('some sources could not be written')
    } else if (parsed !== undefined) settled.push(OLD.context) // readable but empty or foreign: nothing in it to keep
  }

  // ── saved trees and items
  if (present.includes(OLD.snapshots)) {
    let ok = true
    for (const key of safeList(join(baseDir, OLD.snapshots))) {
      try {
        const from = join(baseDir, OLD.snapshots, key)
        if (!statSync(from).isDirectory()) continue
        // force: false keeps what the model already holds under the same name
        cpSync(from, join(baseDir, COURSE_MODEL_DIR, key), { recursive: true, force: false, errorOnExist: false })
        report.treeFolders++
      } catch (e) {
        ok = false
        report.problems.push(`saved course ${key} could not be copied`)
        void e
      }
    }
    if (ok) settled.push(OLD.snapshots)
  }

  // ── concepts, notes and stars
  if (present.includes(OLD.knowledge)) {
    let ok = true
    for (const name of safeList(join(baseDir, OLD.knowledge)).filter((f) => f.endsWith('.json'))) {
      const parsed = readOld(join(baseDir, OLD.knowledge, name), report.problems)
      if (parsed === undefined) {
        ok = false
        continue
      }
      if (!isObj(parsed) || typeof parsed.courseName !== 'string' || !Array.isArray(parsed.entries)) continue
      const folder = courseKeyOf(parsed.courseName)
      if (isObj(files.read(`${folder}/model.json`))) {
        report.knowledgeCourses++
        continue
      }
      const index = { ...(parsed as unknown as CourseKnowledgeIndex), version: 2 as const, courseKey: folder }
      if (files.write(`${folder}/model.json`, index, { pretty: true })) report.knowledgeCourses++
      else {
        ok = false
        report.problems.push(`concepts of ${folder} could not be written`)
      }
    }
    if (ok) settled.push(OLD.knowledge)
  }

  // ── where each class's work lives
  if (present.includes(OLD.map)) {
    const parsed = readOld(join(baseDir, OLD.map), report.problems)
    if (isObj(parsed) && Array.isArray(parsed.courses)) {
      const current = files.read('routes.json')
      const have = isObj(current) && Array.isArray(current.courses) ? (current.courses as Array<{ id?: string }>) : []
      const ids = new Set(have.map((c) => c.id))
      const add = (parsed.courses as Array<{ id?: string }>).filter((c) => c && !ids.has(c.id))
      if (files.write('routes.json', { version: 1, courses: [...have, ...add] }, { pretty: true })) {
        report.routes = (parsed.courses as unknown[]).length
        settled.push(OLD.map)
      } else report.problems.push('routes could not be written')
    } else if (parsed !== undefined) settled.push(OLD.map)
  }

  // ── what is learned per school site
  if (present.includes(OLD.campus)) {
    const parsed = readOld(join(baseDir, OLD.campus), report.problems)
    if (isObj(parsed) && isObj(parsed.domains)) {
      const current = files.read('portals.json')
      const have = isObj(current) && isObj(current.domains) ? current.domains : {}
      const domains = { ...parsed.domains, ...have }
      if (files.write('portals.json', { version: 1, domains }, { pretty: true })) {
        report.portals = Object.keys(parsed.domains).length
        settled.push(OLD.campus)
      } else report.problems.push('portals could not be written')
    } else if (parsed !== undefined) settled.push(OLD.campus)
  }

  // Everything of an old file is in the model: keep the file, out of the way, for good
  if (settled.length > 0) {
    const backup = join(baseDir, LEGACY_BACKUP_DIR)
    mkdirSync(backup, { recursive: true })
    for (const name of settled) {
      let target = join(backup, name)
      for (let i = 2; existsSync(target); i++) target = join(backup, `${name}.${i}`)
      try {
        renameSync(join(baseDir, name), target)
      } catch {
        report.problems.push(`${name} could not be moved to the backup`)
      }
    }
    report.migrated = true
    try {
      mkdirSync(join(baseDir, COURSE_MODEL_DIR), { recursive: true })
      writeFileSync(join(baseDir, COURSE_MODEL_DIR, MIGRATION_MARKER), JSON.stringify({ at: Date.now(), ...report }, null, 2), 'utf8')
    } catch {
      /* the marker is a note for the student's own records; the data is already in place */
    }
  }
  return report
}

function safeList(dir: string): string[] {
  try {
    return readdirSync(dir)
  } catch {
    return []
  }
}
