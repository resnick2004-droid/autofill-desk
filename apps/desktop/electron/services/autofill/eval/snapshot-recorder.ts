/**
 * Saves what a course reader was answered as a course snapshot
 * (eval/course-snapshot-fetch.ts `CourseSnapshotManifest`): the saved course an offline eval case
 * reads instead of the network. Used by the probes of the local test beds (invented courses) and by
 * the read of a student's past courses on a real portal (bench/past-course-read.ts), which hands it
 * bodies with the student's name, classmates' names and grades already taken out. It saves exactly
 * the bodies it is given.
 *
 * One path asked with several queries (the pages of a list, the activities of one module type) gets
 * one entry per query, told apart by the parameters whose values differ; a path asked once is
 * matched by its path alone.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

interface Answer {
  path: string
  query: Record<string, string>
  mime: string
  status: number
  body: Buffer
}

export interface SnapshotRecorder {
  /** Keeps one answered request, as asked (decoded path, its query, the body). First answer wins. */
  remember(asked: URL, status: number, mime: string, body: Buffer): void
  /** Writes the snapshot folder; returns the number of answers saved (0: nothing written). */
  write(): number
}

const EXT: Array<[RegExp, string]> = [
  [/json/, 'json'],
  [/html/, 'html'],
  [/pdf/, 'pdf'],
  [/wordprocessingml/, 'docx'],
  [/presentationml/, 'pptx']
]

/** `dir` empty: a recorder that keeps nothing. */
export function createSnapshotRecorder(dir: string, sourceId: string, origin: string): SnapshotRecorder {
  const saved: Answer[] = []
  return {
    remember(asked, status, mime, body) {
      if (!dir) return
      const query: Record<string, string> = {}
      asked.searchParams.forEach((v, k) => {
        query[k] = v
      })
      const path = decodeURIComponent(asked.pathname)
      if (!saved.some((x) => x.path === path && JSON.stringify(x.query) === JSON.stringify(query))) saved.push({ path, query, mime, status, body })
    },
    write() {
      if (!dir || !saved.length) return 0
      mkdirSync(dir, { recursive: true })
      const byPath = new Map<string, Answer[]>()
      for (const r of saved) byPath.set(r.path, [...(byPath.get(r.path) ?? []), r])
      const responses: Array<{ path: string; query?: Record<string, string>; file: string; mime: string; status?: number }> = []
      let n = 0
      for (const [path, group] of byPath) {
        const keys = new Set<string>()
        for (const r of group) for (const k of Object.keys(r.query)) keys.add(k)
        const differing = [...keys].filter((k) => new Set(group.map((r) => r.query[k] ?? '')).size > 1)
        for (const r of group) {
          const ext = EXT.find(([re]) => re.test(r.mime))?.[1] ?? 'bin'
          const file = `r${String(++n).padStart(3, '0')}.${ext}`
          writeFileSync(join(dir, file), r.body)
          const query = Object.fromEntries(differing.filter((k) => r.query[k] !== undefined).map((k) => [k, r.query[k]]))
          // the manifest's path is read decoded and holds no query or fragment: a file named "Quiz #3" or "100%" keeps its "#" or "%" encoded
          responses.push({ path: path.replace(/[%?#]/g, (c) => encodeURIComponent(c)), ...(group.length > 1 && Object.keys(query).length ? { query } : {}), file, mime: r.mime, ...(r.status !== 200 ? { status: r.status } : {}) })
        }
      }
      writeFileSync(join(dir, 'snapshot.json'), JSON.stringify({ version: 1, sourceId, origin, responses }, null, 2))
      return responses.length
    }
  }
}
