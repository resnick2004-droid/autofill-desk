/**
 * A saved course as the course connector's `PortalFetch` (portal/course/course-source.ts) in the offline
 * eval (docs/quality/process.md §0, "course-first cases"). The connector runs for real; its GET
 * requests are answered from a course snapshot folder instead of the network:
 *
 *   <eval-set>/_courses/<name>/
 *     snapshot.json   CourseSnapshotManifest — which saved body answers which address
 *     <files…>        the saved bodies (API answers, documents), read from disk per request
 *
 * Matching: same origin as the manifest; the path compared after percent-decoding both sides; the
 * query string ignored unless an entry lists `query` (then every listed parameter must be present
 * with that value, and such an entry wins over one without). An address the snapshot does not hold
 * answers 404 and is recorded as a miss; another site's address is refused (status 0) and recorded
 * too. Never the network; nothing is loaded up front (snapshots can be hundreds of MB).
 *
 * Problem messages and recorded requests carry entry indexes, field names and paths only — never a
 * query string or a body.
 */
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { PortalFetch, PortalFetchResult } from '../portal/course/course-source'

/** The manifest's file name inside a snapshot folder. */
export const SNAPSHOT_MANIFEST = 'snapshot.json'

export interface CourseSnapshotManifest {
  version: 1
  /** The connector the snapshot was taken for, e.g. "d2l". Informational. */
  sourceId: string
  /** Scheme + host the saved answers belong to. Requests to any other origin are refused. */
  origin: string
  responses: Array<{
    /** Path as requested, percent-decoded, no query string. */
    path: string
    /** Only when one path has several saved answers: parameters that must be present with these values. */
    query?: Record<string, string>
    /** File inside the snapshot folder holding the body. */
    file: string
    mime: string
    /** Default 200. */
    status?: number
  }>
}

type Entry = CourseSnapshotManifest['responses'][number]

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isStr = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0

/** Percent-decoded path; a malformed escape leaves the path as it is. */
export function decodeSnapshotPath(p: string): string {
  try {
    return decodeURIComponent(p)
  } catch {
    return p
  }
}

/** True when `full` is `root` itself or below it (no `..` step, not another drive/absolute path). */
function isInside(root: string, full: string): boolean {
  const rel = relative(root, full)
  return rel.length > 0 && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

/**
 * A snapshot folder named by a case (`EvalCase.courseSnapshot`), resolved against the eval-set root.
 * null when the path is absolute or leaves the set.
 */
export function resolveCourseSnapshotDir(setRoot: string, rel: string): string | null {
  if (!isStr(rel) || isAbsolute(rel)) return null
  const root = resolve(setRoot)
  const full = resolve(root, rel)
  return isInside(root, full) ? full : null
}

function queryKey(q: Record<string, string> | undefined): string {
  if (!q) return ''
  return JSON.stringify(Object.keys(q).sort().map((k) => [k, q[k]]))
}

/**
 * Reads and checks `<folder>/snapshot.json`. Every problem is listed at once. `manifest.responses`
 * holds only the usable entries (well formed, body file inside the folder and present, not a repeat
 * of an earlier entry); a manifest that cannot be read comes back empty.
 */
export function loadCourseSnapshot(folder: string): { manifest: CourseSnapshotManifest; problems: string[] } {
  const problems: string[] = []
  const manifest: CourseSnapshotManifest = { version: 1, sourceId: '', origin: '', responses: [] }
  const root = resolve(folder)
  try {
    if (!statSync(root).isDirectory()) return { manifest, problems: ['course snapshot folder is not a folder'] }
  } catch {
    return { manifest, problems: ['course snapshot folder not found'] }
  }
  const manifestPath = join(root, SNAPSHOT_MANIFEST)
  if (!existsSync(manifestPath)) return { manifest, problems: [`${SNAPSHOT_MANIFEST} missing`] }
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(manifestPath, 'utf8'))
  } catch (err) {
    return { manifest, problems: [`${SNAPSHOT_MANIFEST} ${err instanceof SyntaxError ? 'is not valid JSON' : 'could not be read'}`] }
  }
  if (!isObj(raw)) return { manifest, problems: [`${SNAPSHOT_MANIFEST} must be a JSON object`] }

  if (raw.version !== 1) problems.push('version must be 1')
  if (!isStr(raw.sourceId)) problems.push('sourceId is required (non-empty string)')
  else manifest.sourceId = raw.sourceId
  let originOk = false
  if (!isStr(raw.origin)) {
    problems.push('origin is required (scheme and host, e.g. https://lms.example.edu)')
  } else {
    try {
      const u = new URL(raw.origin)
      originOk = (u.protocol === 'https:' || u.protocol === 'http:') && u.origin === raw.origin
    } catch {
      originOk = false
    }
    if (originOk) manifest.origin = raw.origin
    else problems.push('origin must be a scheme and host only (e.g. https://lms.example.edu)')
  }

  if (!Array.isArray(raw.responses) || raw.responses.length === 0) {
    problems.push('responses must be a non-empty list')
    return { manifest, problems }
  }
  let realRoot = root
  try {
    realRoot = realpathSync(root)
  } catch {
    realRoot = root
  }
  const seen = new Map<string, number>()
  raw.responses.forEach((e: unknown, i: number) => {
    const at = `responses[${i}]`
    if (!isObj(e)) {
      problems.push(`${at} must be an object`)
      return
    }
    const before = problems.length
    if (!isStr(e.path) || !e.path.startsWith('/')) problems.push(`${at}.path must be a path starting with "/"`)
    else if (/[?#]/.test(e.path)) problems.push(`${at}.path must not hold a query string or fragment (use query)`)
    if (e.query !== undefined) {
      if (!isObj(e.query) || Object.keys(e.query).length === 0 || !Object.values(e.query).every((v) => typeof v === 'string')) {
        problems.push(`${at}.query must be an object of parameter names to string values`)
      }
    }
    if (!isStr(e.mime)) problems.push(`${at}.mime is required (non-empty string)`)
    if (e.status !== undefined && !(Number.isInteger(e.status) && (e.status as number) >= 100 && (e.status as number) <= 599)) {
      problems.push(`${at}.status must be a whole number from 100 to 599`)
    }
    if (!isStr(e.file)) {
      problems.push(`${at}.file is required (non-empty string)`)
    } else if (isAbsolute(e.file) || !isInside(root, resolve(root, e.file))) {
      problems.push(`${at}.file is outside the snapshot folder`)
    } else {
      const full = resolve(root, e.file)
      let isFile = false
      try {
        isFile = statSync(full).isFile()
      } catch {
        isFile = false
      }
      if (!isFile) problems.push(`${at}.file not found in the snapshot folder`)
      else {
        // A link inside the folder that points out of it is an escape too
        let real = full
        try {
          real = realpathSync(full)
        } catch {
          real = full
        }
        if (!isInside(realRoot, real)) problems.push(`${at}.file is outside the snapshot folder`)
      }
    }
    if (problems.length > before) return
    const entry = e as unknown as Entry
    const key = `${decodeSnapshotPath(entry.path)} ${queryKey(entry.query)}`
    const prev = seen.get(key)
    if (prev !== undefined) {
      problems.push(`${at} repeats the path and query of responses[${prev}]`)
      return
    }
    seen.set(key, i)
    manifest.responses.push({
      path: entry.path,
      ...(entry.query ? { query: { ...entry.query } } : {}),
      file: entry.file,
      mime: entry.mime,
      ...(entry.status !== undefined ? { status: entry.status } : {})
    })
  })
  return { manifest, problems }
}

/** Path of an address for the request log: decoded, never a query string. */
function logPath(u: URL, sameOrigin: boolean): string {
  // data:, blob:, file: … carry content or local paths in the "path": name the scheme only
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return `${u.protocol}(address)`
  const p = decodeSnapshotPath(u.pathname)
  return sameOrigin ? p : `${u.origin}${p}`
}

/**
 * `PortalFetch` over a saved course. A relative address is read against the snapshot's origin (as a
 * signed-in tab would). `requests()` lists every request in order (paths only), `misses()` the
 * distinct paths that had no saved answer (another site's address included, with its origin).
 */
export function createSnapshotPortalFetch(folder: string): {
  fetch: PortalFetch
  requests(): Array<{ path: string; status: number }>
  misses(): string[]
} {
  const root = resolve(folder)
  const { manifest } = loadCourseSnapshot(root)
  const entries = manifest.responses.map((e) => ({ ...e, decoded: decodeSnapshotPath(e.path), full: resolve(root, e.file) }))
  const log: Array<{ path: string; status: number }> = []
  const missed: string[] = []
  const miss = (path: string): void => {
    if (!missed.includes(path)) missed.push(path)
  }
  const fail = (status: number, error: string): PortalFetchResult => ({ ok: false, status, mime: '', bytes: null, error })

  const fetch: PortalFetch = {
    async get(url: string, signal: AbortSignal): Promise<PortalFetchResult> {
      if (signal?.aborted) return fail(0, 'aborted')
      let u: URL
      try {
        u = manifest.origin ? new URL(url, manifest.origin) : new URL(url)
      } catch {
        log.push({ path: '(not an address)', status: 0 })
        miss('(not an address)')
        return fail(0, 'not an address')
      }
      const sameOrigin = Boolean(manifest.origin) && u.origin === manifest.origin
      const path = logPath(u, sameOrigin)
      if (!sameOrigin) {
        log.push({ path, status: 0 })
        miss(path)
        return fail(0, "refused: not the saved course's site")
      }
      const candidates = entries.filter((e) => e.decoded === path)
      const byQuery = candidates
        .filter((e) => e.query && Object.entries(e.query).every(([k, v]) => u.searchParams.get(k) === v))
        .sort((a, b) => Object.keys(b.query ?? {}).length - Object.keys(a.query ?? {}).length)
      const hit = byQuery[0] ?? candidates.find((e) => !e.query)
      if (!hit || !isInside(root, hit.full)) {
        log.push({ path, status: 404 })
        miss(path)
        return fail(404, 'not in the course snapshot')
      }
      let bytes: Buffer
      try {
        bytes = await readFile(hit.full)
      } catch {
        log.push({ path, status: 404 })
        miss(path)
        return fail(404, 'saved body could not be read')
      }
      if (signal?.aborted) return fail(0, 'aborted')
      const status = hit.status ?? 200
      log.push({ path, status })
      return { ok: status >= 200 && status < 300, status, mime: hit.mime, bytes, finalUrl: u.href }
    }
  }
  return {
    fetch,
    requests: () => log.map((r) => ({ ...r })),
    misses: () => [...missed]
  }
}
