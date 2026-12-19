/**
 * An invented scan-heavy course for timing and concurrency tests. Four teaching modules of two
 * scanned readings each (module 2 also a scanned map, module 4 a scanned sample paper and a weekly
 * response), a syllabus, and a whole-course final paper whose module holds only the assignment and
 * its instruction handout. The handout names readings (picks); the rest of the course comes in
 * through the course so far. Ten scanned documents in all.
 *  - Final Paper: own instruction document → picks (two named scans) → the course so far (eight).
 *  - Module 4 Response: its unit's three scans and a reading its page names → picks only.
 */
import type { CourseNode, CourseSource, CourseSourceContext, CourseTree } from '../../electron/services/autofill/portal/course/course-source'

export const SCAN_COURSE_ORIGIN = 'https://lms.example.edu'
export const SCAN_COURSE_URL = `${SCAN_COURSE_ORIGIN}/course/505/home`
export const SCAN_COURSE = 'HIST 230 Canals and Commerce'

let seq = 0
function n(p: Partial<CourseNode> & Pick<CourseNode, 'id' | 'kind' | 'title'>): CourseNode {
  return { parentId: null, order: seq++, readable: p.kind === 'file', ...p }
}

const READINGS: Array<[string, string]> = [
  ['Locks and Ledgers - Fenwright', 'locks-and-ledgers.pdf'],
  ['The Towpath Economy - Abernathy', 'towpath-economy.pdf'],
  ['Barge Families - Calloway', 'barge-families.pdf'],
  ['Tolls of the Grand Junction - Marsh', 'tolls.pdf'],
  ['Navvies at Work - Oduya', 'navvies.pdf'],
  ['The Stoppage of 1842 - Pell', 'stoppage.pdf'],
  ['Coal by Water - Ingram', 'coal-by-water.pdf'],
  ['Railway Rivals - Sutcliffe', 'railway-rivals.pdf']
]

export const HANDOUT_TEXT =
  'Final Paper. Write 2,000 words on how canals changed the trade of the towns they reached. ' +
  'Draw on the whole course, and discuss at least Locks and Ledgers and The Towpath Economy in depth. ' +
  'Cite every reading by page. Due in the last week of term. '.repeat(6)

export function scanCourse(): CourseTree {
  seq = 0
  const nodes: CourseNode[] = [n({ id: 'module:syllabus', kind: 'module', title: 'SYLLABUS' })]
  nodes.push(n({ id: 'file:syllabus', parentId: 'module:syllabus', kind: 'file', title: 'HIST 230 Syllabus', fileName: 'syllabus.txt' }))
  for (let m = 1; m <= 4; m++) {
    nodes.push(n({ id: `module:m${m}`, kind: 'module', title: `Module ${m} - ${['Beginnings', 'Labour', 'Money', 'Decline'][m - 1]}` }))
    for (let r = 0; r < 2; r++) {
      const [title, fileName] = READINGS[(m - 1) * 2 + r]
      nodes.push(n({ id: `file:m${m}-r${r + 1}`, parentId: `module:m${m}`, kind: 'file', title, fileName }))
    }
    if (m === 2) nodes.push(n({ id: 'file:m2-map', parentId: 'module:m2', kind: 'file', title: 'Canal map of 1830', fileName: 'map.pdf' }))
    if (m === 4) {
      nodes.push(n({ id: 'file:m4-sample', parentId: 'module:m4', kind: 'file', title: 'A sample paper from a past term', fileName: 'sample.pdf' }))
      nodes.push(n({ id: 'assignment:m4', parentId: 'module:m4', kind: 'assignment', title: 'Module 4 Response', readable: false, url: `${SCAN_COURSE_ORIGIN}/dropbox/view?db=44&ou=505` }))
    }
  }
  nodes.push(n({ id: 'module:final', kind: 'module', title: 'FINAL PAPER' }))
  nodes.push(n({ id: 'assignment:final', parentId: 'module:final', kind: 'assignment', title: 'Final Paper', readable: false, url: `${SCAN_COURSE_ORIGIN}/dropbox/view?db=99&ou=505` }))
  nodes.push(n({ id: 'file:final-handout', parentId: 'module:final', kind: 'file', title: 'Final Paper', fileName: 'final-paper.txt' }))
  return { version: 1, sourceId: 'fake', courseName: SCAN_COURSE, courseUrl: SCAN_COURSE_URL, readAt: Date.UTC(2031, 2, 1), nodes }
}

export const SCAN_COURSE_ASSIGNMENT = {
  title: 'Final Paper',
  url: `${SCAN_COURSE_ORIGIN}/dropbox/view?db=99&ou=505`,
  pageText: 'Submit your final paper here.',
  isDeliverable: true
}

export const SCAN_COURSE_UNIT_ASSIGNMENT = {
  title: 'Module 4 Response',
  url: `${SCAN_COURSE_ORIGIN}/dropbox/view?db=44&ou=505`,
  pageText: 'Respond to this module’s readings in 500 words, and compare them with Locks and Ledgers from the first module.',
  isDeliverable: true
}

/** Ids of the course's scanned documents. */
export const SCAN_COURSE_SCANS = ['file:m2-map', 'file:m4-sample', ...READINGS.map((_, i) => `file:m${Math.floor(i / 2) + 1}-r${(i % 2) + 1}`)]

/**
 * A source that serves the course: text files as text, scans as the given bytes (one per id), each
 * read through `ctx.readDocument`; every read's start and end are recorded.
 */
export function scanCourseSource(
  scanBytes: (nodeId: string) => Buffer,
  reads: Array<{ nodeId: string; start: number; end: number }>
): CourseSource {
  return {
    id: 'fake',
    canServe: (u) => u.startsWith(SCAN_COURSE_ORIGIN),
    listCourse: async () => scanCourse(),
    readItem: async (_t, node, ctx: CourseSourceContext) => {
      const at = { nodeId: node.id, start: Date.now(), end: 0 }
      reads.push(at)
      try {
        if (node.id === 'file:final-handout') return { nodeId: node.id, doc: await ctx.readDocument(Buffer.from(HANDOUT_TEXT), 'final-paper.txt', { signal: ctx.signal }) }
        if (node.id === 'file:syllabus') {
          const text = `HIST 230 Syllabus. ${'Weekly readings are listed by module; papers are graded on argument, evidence and citation. '.repeat(12)}`
          return { nodeId: node.id, doc: await ctx.readDocument(Buffer.from(text), 'syllabus.txt', { signal: ctx.signal }) }
        }
        if (SCAN_COURSE_SCANS.includes(node.id)) return { nodeId: node.id, doc: await ctx.readDocument(scanBytes(node.id), node.fileName || 'scan.pdf', { signal: ctx.signal }) }
        return null
      } finally {
        at.end = Date.now()
      }
    }
  }
}

/** Most reads running at the same moment among the given reads. */
export function mostAtOnce(reads: Array<{ start: number; end: number }>): number {
  const ev = reads.flatMap((r) => [
    [r.start, 1],
    [r.end, -1]
  ]).sort((a, b) => a[0] - b[0] || a[1] - b[1])
  let now = 0
  let most = 0
  for (const [, d] of ev) {
    now += d
    most = Math.max(most, now)
  }
  return most
}
