/**
 * The saved course: one tree per course and the content of each item read from it
 * (portal/course/course-source.ts, docs/archive/roadmap-2026-12-13.md R2). Files on the student's computer only:
 *
 *   <baseDir>/course-snapshots/<courseKey>/tree.json
 *   <baseDir>/course-snapshots/<courseKey>/items/<sha1 of nodeId>.json
 *
 * Writes are atomic (temp file + rename). Reads are tolerant: a missing, damaged or foreign file is
 * "not saved", never a throw. An item is reused for as long as the tree it was read under is in use:
 * saving a newly read tree (a different `readAt`) drops the items saved under the older one.
 *
 * No `electron` import: the caller passes the folder, so tests run without the app.
 */
import { createHash, randomBytes } from 'crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'fs'
import { join } from 'path'
import type { CourseItemContent, CourseNode, CourseTree, DocumentTextQuality } from './course-source'

const SNAPSHOT_DIR = 'course-snapshots'
const DOC_QUALITIES: DocumentTextQuality[] = ['text', 'scanned', 'unreadable', 'media', 'empty']

/**
 * Folder name for a course. Same normalisation as course-context-store.ts `normalizeCourseKey`
 * (kept local so this file imports nothing from electron), then made safe for a folder name.
 */
export function courseSnapshotKey(courseName: string): string {
  const key = (courseName || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/ /g, '-')
  if (!key) return `course-${sha1(courseName || '').slice(0, 12)}`
  // Very long names: keep a readable start plus a hash so two long names never share a folder
  return key.length <= 80 ? key : `${key.slice(0, 64)}-${sha1(key).slice(0, 12)}`
}

function sha1(s: string): string {
  return createHash('sha1').update(s, 'utf8').digest('hex')
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function validNode(v: unknown): v is CourseNode {
  return (
    isObject(v) &&
    typeof v.id === 'string' &&
    v.id.length > 0 &&
    (v.parentId === null || typeof v.parentId === 'string') &&
    typeof v.kind === 'string' &&
    typeof v.title === 'string' &&
    typeof v.readable === 'boolean'
  )
}

function validTree(v: unknown): v is CourseTree {
  return (
    isObject(v) &&
    v.version === 1 &&
    typeof v.sourceId === 'string' &&
    typeof v.courseName === 'string' &&
    typeof v.courseUrl === 'string' &&
    typeof v.readAt === 'number' &&
    Number.isFinite(v.readAt) &&
    Array.isArray(v.nodes) &&
    v.nodes.every(validNode)
  )
}

function validItem(v: unknown, nodeId: string): v is CourseItemContent {
  if (!isObject(v) || v.nodeId !== nodeId || !isObject(v.doc)) return false
  const d = v.doc
  return (
    typeof d.text === 'string' &&
    typeof d.quality === 'string' &&
    DOC_QUALITIES.includes(d.quality as DocumentTextQuality) &&
    typeof d.kind === 'string' &&
    typeof d.byteLength === 'number'
  )
}

function readJson(file: string): unknown {
  try {
    if (!existsSync(file)) return null
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

/** Writes `data` as JSON through a temp file in the same folder, then renames it into place. */
function writeJsonAtomic(file: string, data: unknown, dir: string): boolean {
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
  try {
    mkdirSync(dir, { recursive: true })
    writeFileSync(tmp, JSON.stringify(data), 'utf8')
    renameSync(tmp, file)
    return true
  } catch {
    try {
      if (existsSync(tmp)) unlinkSync(tmp)
    } catch {
      /* nothing more to do */
    }
    return false
  }
}

export class CourseSnapshotStore {
  private readonly root: string

  constructor(baseDir: string) {
    this.root = join(baseDir, SNAPSHOT_DIR)
  }

  /** The course's folder (exposed for tests and diagnostics). */
  courseDir(courseName: string): string {
    return join(this.root, courseSnapshotKey(courseName))
  }

  private treeFile(courseName: string): string {
    return join(this.courseDir(courseName), 'tree.json')
  }

  private itemsDir(courseName: string): string {
    return join(this.courseDir(courseName), 'items')
  }

  private itemFile(courseName: string, nodeId: string): string {
    return join(this.itemsDir(courseName), `${sha1(nodeId)}.json`)
  }

  /** The saved tree, or null when none is saved or the file is damaged. */
  loadTree(courseName: string): CourseTree | null {
    const v = readJson(this.treeFile(courseName))
    return validTree(v) ? v : null
  }

  /**
   * Saves the tree under its `courseName`. A tree from a newer read replaces the items saved under
   * the older one (an item is reused only while its tree is in use). Never throws; false on failure.
   */
  saveTree(tree: CourseTree): boolean {
    try {
      const previous = this.loadTree(tree.courseName)
      if (!previous || previous.readAt !== tree.readAt) this.clearItems(tree.courseName)
      return writeJsonAtomic(this.treeFile(tree.courseName), tree, this.courseDir(tree.courseName))
    } catch {
      return false
    }
  }

  /** The saved content of one node, or null when none is saved or the file is damaged. */
  loadItem(courseName: string, nodeId: string): CourseItemContent | null {
    const v = readJson(this.itemFile(courseName, nodeId))
    return validItem(v, nodeId) ? v : null
  }

  /** Saves one node's content (whatever its quality). Never throws; false on failure. */
  saveItem(courseName: string, item: CourseItemContent): boolean {
    try {
      return writeJsonAtomic(this.itemFile(courseName, item.nodeId), item, this.itemsDir(courseName))
    } catch {
      return false
    }
  }

  /** Removes everything saved for the course. Never throws. */
  clearCourse(courseName: string): void {
    try {
      rmSync(this.courseDir(courseName), { recursive: true, force: true })
    } catch {
      /* already gone or not removable: nothing saved is trusted more than before */
    }
  }

  private clearItems(courseName: string): void {
    try {
      rmSync(this.itemsDir(courseName), { recursive: true, force: true })
    } catch {
      /* ignore */
    }
  }
}
