/**
 * The saved course: one tree per course and the content of each item read from it
 * (portal/course/course-source.ts, docs/archive/roadmap-2026-12-13.md R2), kept in the Course Model's
 * folder (course-files.ts):
 *
 *   <courseKey>/tree.json
 *   <courseKey>/items/<sha1 of nodeId>.json
 *
 * Reads are tolerant: a missing, damaged or foreign file is "not saved", never a throw. An item is
 * reused for as long as the tree it was read under is in use: saving a newly read tree (a different
 * `readAt`) drops the items saved under the older one.
 */
import { createHash } from 'crypto'
import type { CourseFiles } from './course-files'
import type { CourseItemContent, CourseNode, CourseTree, DocumentTextQuality } from '../course/course-source'

const DOC_QUALITIES: DocumentTextQuality[] = ['text', 'scanned', 'unreadable', 'media', 'empty']

/**
 * Folder name for a course: the course's name normalised (source-store.ts `normalizeCourseKey`), then made
 * safe for a folder name.
 */
export function courseKeyOf(courseName: string): string {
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

export class TreeStore {
  constructor(private readonly files: CourseFiles) {}

  private treeFile(courseName: string): string {
    return `${courseKeyOf(courseName)}/tree.json`
  }

  private itemsDir(courseName: string): string {
    return `${courseKeyOf(courseName)}/items`
  }

  private itemFile(courseName: string, nodeId: string): string {
    return `${this.itemsDir(courseName)}/${sha1(nodeId)}.json`
  }

  /** The saved tree, or null when none is saved or the file is damaged. */
  loadTree(courseName: string): CourseTree | null {
    const v = this.files.read(this.treeFile(courseName))
    return validTree(v) ? v : null
  }

  /** Every saved tree: the courses the app has read, whatever list they were read from. */
  listTrees(): CourseTree[] {
    return this.files
      .list('')
      .map((key) => this.files.read(`${key}/tree.json`))
      .filter((v): v is CourseTree => validTree(v))
  }

  /**
   * Saves the tree under its `courseName`. A tree from a newer read replaces the items saved under
   * the older one (an item is reused only while its tree is in use). Never throws; false on failure.
   */
  saveTree(tree: CourseTree): boolean {
    try {
      const previous = this.loadTree(tree.courseName)
      if (!previous || previous.readAt !== tree.readAt) this.files.remove(this.itemsDir(tree.courseName))
      return this.files.write(this.treeFile(tree.courseName), tree)
    } catch {
      return false
    }
  }

  /** The saved content of one node, or null when none is saved or the file is damaged. */
  loadItem(courseName: string, nodeId: string): CourseItemContent | null {
    const v = this.files.read(this.itemFile(courseName, nodeId))
    return validItem(v, nodeId) ? v : null
  }

  /** The nodes of the course whose content is saved (read), from the folder alone: nothing is opened. */
  savedItemIds(courseName: string, nodes: readonly { id: string }[]): Set<string> {
    const saved = new Set(this.files.list(this.itemsDir(courseName)))
    return new Set(nodes.filter((n) => saved.has(`${sha1(n.id)}.json`)).map((n) => n.id))
  }

  /** Saves one node's content (whatever its quality). Never throws; false on failure. */
  saveItem(courseName: string, item: CourseItemContent): boolean {
    try {
      return this.files.write(this.itemFile(courseName, item.nodeId), item)
    } catch {
      return false
    }
  }

  /** Removes the saved tree and items of the course; what was learned from them stays in the model. */
  clearReads(courseName: string): void {
    this.files.remove(this.treeFile(courseName))
    this.files.remove(this.itemsDir(courseName))
  }
}
