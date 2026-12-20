import type { CourseMapEntry, CourseMapPatch, CourseWorkLocation } from '@copilot/shared'
import { isStaleAuthCallbackUrl } from '../../browser/tab-match'
import type { CourseFiles } from './course-files'

/** Longest course name a saved route keeps. */
export const ROUTE_NAME_MAX = 48

function tagOf(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Whether a saved course name and a checklist item's course name are the same class. */
export function courseNamesMatch(courseName: string, itemCourse: string): boolean {
  const a = tagOf(courseName)
  const b = tagOf(itemCourse)
  if (!a || !b) return false
  // A saved name is cut at ROUTE_NAME_MAX letters, so a long course name arrives here as a bare prefix of the item's
  const cut = (short: string, long: string) => short.length >= ROUTE_NAME_MAX - 1 && long.startsWith(short)
  return a === b || (a.length >= 5 && b.startsWith(`${a} `)) || (b.length >= 5 && a.startsWith(`${b} `)) || cut(a, b) || cut(b, a)
}

const ROUTES_FILE = 'routes.json'

/**
 * Returns `true` only when `url` is a real navigable http(s) URL — rejecting browser error pages
 * (`chrome-error://chromewebdata/`), `about:blank`, and transient OAuth callback URLs that must
 * never be persisted as a course's `workUrl`.
 */
export function isUsableCourseWorkUrl(url: string | undefined | null): boolean {
  const clean = String(url || '').trim()
  if (!clean || !/^https?:\/\//i.test(clean)) return false
  return !isStaleAuthCallbackUrl(clean)
}

export function sanitizeCourseWorkUrl(workUrl: string | undefined, courseUrl: string | undefined): string {
  const cleanWork = String(workUrl || '').trim()
  const cleanCourse = String(courseUrl || '').trim()
  if (isUsableCourseWorkUrl(cleanWork)) return cleanWork
  if (isUsableCourseWorkUrl(cleanCourse)) return cleanCourse
  return ''
}

interface CourseMapFile {
  version: 1
  courses: CourseMapEntry[]
}

const VALID_LOCATIONS = new Set<CourseWorkLocation>([
  'dashboard',
  'course-page',
  'external',
  'email',
  'in-person',
  'unknown'
])

function normalizeKey(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function normalizeUrl(url: string): string {
  return url.trim().split('#')[0].replace(/\/+$/, '')
}

function courseMatches(a: CourseMapEntry, name: string, courseUrl?: string): boolean {
  const cleanUrl = courseUrl ? normalizeUrl(courseUrl) : ''
  if (cleanUrl && a.courseUrl && normalizeUrl(a.courseUrl) === cleanUrl) return true
  const na = normalizeKey(a.name)
  const nb = normalizeKey(name)
  if (!na || !nb) return false
  if (na === nb) return true
  // Match short course codes (e.g. "econ 202") against full names ("econ 202 macroeconomics")
  if (na.length >= 5 && nb.startsWith(`${na} `)) return true
  if (nb.length >= 5 && na.startsWith(`${nb} `)) return true
  return false
}

/**
 * Where each class's work lives (`routes.json`): the student's personal semester layout learned during
 * the one-time "Map My Classes" discovery loop (or customized manually), so everyday Daily Sweeps jump
 * directly to where each class's work actually lives (Portal Home, Course Tab, Cengage/WebAssign/etc.,
 * Email, or In-Person). It is the course list of the Course Model: the same course is named here, in
 * its tree, its sources and its concepts.
 */
export class RouteStore {
  private data: CourseMapFile | null = null

  constructor(private readonly files: CourseFiles) {}

  private load(): CourseMapFile {
    if (this.data) return this.data
    const parsed = this.files.read(ROUTES_FILE) as Partial<CourseMapFile> | null
    if (parsed && Array.isArray(parsed.courses)) {
      let healed = false
      const courses = parsed.courses
        .filter((c) => c && typeof c.id === 'string' && typeof c.name === 'string')
        .map((c) => {
          if (c.workUrl && !isUsableCourseWorkUrl(c.workUrl)) {
            healed = true
            return { ...c, workUrl: sanitizeCourseWorkUrl(c.workUrl, c.courseUrl) }
          }
          return c
        })
      this.data = { version: 1, courses }
      if (healed) this.persist()
      return this.data
    }
    this.data = { version: 1, courses: [] }
    return this.data
  }

  private persist(): void {
    if (!this.data) return
    if (!this.files.write(ROUTES_FILE, this.data, { pretty: true })) console.warn('[CourseModel] Failed to save the course routes')
  }

  list(): CourseMapEntry[] {
    return this.load().courses.map((c) => ({ ...c }))
  }

  find(name: string, courseUrl?: string): CourseMapEntry | undefined {
    return this.load().courses.find((c) => courseMatches(c, name, courseUrl))
  }

  findById(id: string): CourseMapEntry | undefined {
    return this.load().courses.find((c) => c.id === id)
  }

  upsert(input: {
    name: string
    portalDomain: string
    courseUrl?: string
    location: CourseWorkLocation
    workUrl?: string
    workLabel?: string
    enabled?: boolean
    needsSignIn?: boolean
    notes?: string
    lastCheckedAt?: number
    lastFoundCount?: number
  }): CourseMapEntry {
    const file = this.load()
    const existing = file.courses.find((c) => courseMatches(c, input.name, input.courseUrl))
    const location: CourseWorkLocation = VALID_LOCATIONS.has(input.location)
      ? input.location
      : 'unknown'

    if (existing) {
      if (input.name.trim()) existing.name = input.name.trim().slice(0, ROUTE_NAME_MAX)
      if (input.portalDomain) existing.portalDomain = input.portalDomain
      if (input.courseUrl) existing.courseUrl = input.courseUrl.trim()
      existing.location = location
      if (input.workUrl !== undefined) {
        existing.workUrl = sanitizeCourseWorkUrl(input.workUrl, existing.courseUrl)
      }
      if (input.workLabel !== undefined) existing.workLabel = input.workLabel.trim()
      if (typeof input.enabled === 'boolean') existing.enabled = input.enabled
      if (typeof input.needsSignIn === 'boolean') existing.needsSignIn = input.needsSignIn
      if (input.notes !== undefined) existing.notes = input.notes.trim() || undefined
      if (typeof input.lastCheckedAt === 'number') existing.lastCheckedAt = input.lastCheckedAt
      if (typeof input.lastFoundCount === 'number') existing.lastFoundCount = input.lastFoundCount
      this.persist()
      return { ...existing }
    }

    const created: CourseMapEntry = {
      id: `crs_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name: input.name.trim().slice(0, ROUTE_NAME_MAX),
      portalDomain: input.portalDomain,
      courseUrl: (input.courseUrl || '').trim(),
      location,
      workUrl: sanitizeCourseWorkUrl(input.workUrl, input.courseUrl),
      workLabel:
        (input.workLabel || '').trim() ||
        (location === 'dashboard'
          ? 'Portal Home'
          : location === 'in-person'
            ? 'In-Person Only'
            : location === 'external'
              ? 'External Platform'
              : location === 'email'
                ? 'School Email'
                : 'Course Page'),
      enabled: typeof input.enabled === 'boolean' ? input.enabled : location !== 'in-person',
      needsSignIn: input.needsSignIn ?? false,
      notes: input.notes?.trim() || undefined,
      lastCheckedAt: input.lastCheckedAt,
      lastFoundCount: input.lastFoundCount
    }

    file.courses.push(created)
    if (file.courses.length > 24) {
      file.courses = file.courses.slice(-24)
    }
    this.persist()
    return { ...created }
  }

  update(courseId: string, patch: CourseMapPatch): CourseMapEntry | null {
    const file = this.load()
    const item = file.courses.find((c) => c.id === courseId)
    if (!item) return null

    if (typeof patch.name === 'string' && patch.name.trim()) {
      item.name = patch.name.trim().slice(0, ROUTE_NAME_MAX)
    }
    if (typeof patch.courseUrl === 'string') {
      item.courseUrl = patch.courseUrl.trim()
    }
    if (patch.location && VALID_LOCATIONS.has(patch.location)) {
      item.location = patch.location
      if (patch.location === 'in-person' && patch.enabled === undefined) {
        item.enabled = false
      } else if (patch.location !== 'in-person' && patch.enabled === undefined) {
        item.enabled = true
      }
    }
    if (typeof patch.workUrl === 'string') {
      item.workUrl = sanitizeCourseWorkUrl(patch.workUrl, item.courseUrl)
    }
    if (typeof patch.workLabel === 'string') {
      item.workLabel = patch.workLabel.trim()
    }
    if (typeof patch.enabled === 'boolean') {
      item.enabled = patch.enabled
    }
    if (typeof patch.needsSignIn === 'boolean') {
      item.needsSignIn = patch.needsSignIn
    }
    if (typeof patch.notes === 'string') {
      item.notes = patch.notes.trim() || undefined
    }

    this.persist()
    return { ...item }
  }

  remove(courseId: string): void {
    const file = this.load()
    file.courses = file.courses.filter((c) => c.id !== courseId)
    this.persist()
  }

  clear(): void {
    this.data = { version: 1, courses: [] }
    this.persist()
  }
}

