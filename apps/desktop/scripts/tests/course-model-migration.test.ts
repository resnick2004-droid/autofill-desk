/**
 * Moving the four older course stores into the Course Model loses nothing (NOT-5: "Migrate existing
 * files with nothing lost"). Real-shaped synthetic data in a temp folder; no student data.
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CourseModel } from '../../electron/services/autofill/portal/course-model/course-model'
import { LEGACY_BACKUP_DIR } from '../../electron/services/autofill/portal/course-model/migrate-legacy'
import { courseKeyOf } from '../../electron/services/autofill/portal/course-model/tree-store'
import type { TestSuite } from './suites'

const NOW = 1_790_000_000_000
const snippet = (id: string, course: string, title: string): Record<string, unknown> => ({
  id,
  courseKey: new CourseModel(null).sources.normalizeCourseKey(course),
  courseName: course,
  title,
  sourceKind: 'reading',
  excerpt: `${title}: a reading the student's course assigned. ${'It explains one idea of the unit in plain sentences. '.repeat(6)}`,
  keywords: ['reading'],
  fetchedAt: NOW
})
const entry = (title: string, starred = false): Record<string, unknown> => ({
  id: `e-${title}`,
  kind: 'concept',
  title,
  summary: `${title} in one sentence.`,
  keywords: [title.toLowerCase()],
  citations: [{ sourceId: 'file:m1', sourceTitle: 'Unit 1 slides', page: 2 }],
  starred,
  updatedAt: NOW
})

function writeLegacy(dir: string): void {
  writeFileSync(join(dir, 'course-context.json'), JSON.stringify({ version: 1, snippets: [snippet('s1', 'ECON 210', 'Chapter 1'), snippet('s2', 'ART 100', 'Colour theory')] }))
  const snap = join(dir, 'course-snapshots', courseKeyOf('ECON 210'))
  mkdirSync(join(snap, 'items'), { recursive: true })
  writeFileSync(join(snap, 'tree.json'), JSON.stringify({ version: 1, sourceId: 'd2l', courseName: 'ECON 210', courseUrl: 'https://lms.test/c/210', readAt: NOW, nodes: [] }))
  writeFileSync(join(snap, 'items', `${createHash('sha1').update('file:m1').digest('hex')}.json`), JSON.stringify({ nodeId: 'file:m1', doc: { text: 'x', quality: 'text', kind: 'pdf', byteLength: 1 } }))
  mkdirSync(join(dir, 'course-knowledge'), { recursive: true })
  writeFileSync(
    join(dir, 'course-knowledge', 'econ-210.json'),
    JSON.stringify({ version: 1, courseKey: 'econ-210', courseName: 'ECON 210', subjectSignals: [], sources: {}, entries: [entry('Elasticity', true)], studentNotes: [{ id: 'n1', title: 'My note', body: 'Always state the sign.', pinnedToAutomation: true, updatedAt: NOW }], updatedAt: NOW })
  )
  writeFileSync(join(dir, 'course-map.json'), JSON.stringify({ version: 1, courses: [{ id: 'course_1', name: 'ECON 210', portalDomain: 'lms.test', courseUrl: 'https://lms.test/c/210', location: 'course-page', workUrl: 'https://lms.test/c/210', enabled: true, needsSignIn: false, lastCheckedAt: NOW, lastFoundCount: 2 }] }))
  writeFileSync(join(dir, 'campus-memory.json'), JSON.stringify({ version: 1, domains: { 'lms.test': { hostname: 'lms.test', routes: [], autosaveRoutes: ['lms.test/courses/*/quizzes/*/take'], totalScans: 3, updatedAt: NOW } } }))
}

export const suite: TestSuite = {
  name: 'course-model migration (nothing lost)',
  async run() {
    const dir = mkdtempSync(join(tmpdir(), 'af-course-migrate-'))
    try {
      writeLegacy(dir)
      const model = new CourseModel(dir)
      assert.equal(model.migration!.migrated, true)
      assert.deepEqual(model.migration!.problems, [])

      // Every kind of old data is reachable through the one model
      assert.deepEqual(model.sources.listForCourse('ECON 210').map((s) => s.title), ['Chapter 1'])
      assert.deepEqual(model.sources.listForCourse('ART 100').map((s) => s.title), ['Colour theory'], 'a course with sources only is kept')
      assert.equal(model.tree.loadTree('ECON 210')!.courseUrl, 'https://lms.test/c/210')
      assert.equal(model.tree.loadItem('ECON 210', 'file:m1')!.doc.text, 'x')
      const brain = model.concepts.load('ECON 210')!
      assert.equal(brain.entries[0].starred, true, 'a star survives')
      assert.equal(brain.studentNotes[0].body, 'Always state the sign.', 'a student note survives')
      assert.equal(model.routes.findById('course_1')!.portalDomain, 'lms.test')
      assert.equal(model.portals.isKnownAutosaveRoute('https://lms.test/courses/77/quizzes/9/take'), true)

      // The old files are moved, whole, to a backup, not deleted
      assert.ok(!existsSync(join(dir, 'course-context.json')))
      const backup = readdirSync(join(dir, LEGACY_BACKUP_DIR)).sort()
      assert.deepEqual(backup, ['campus-memory.json', 'course-context.json', 'course-knowledge', 'course-map.json', 'course-snapshots'])
      assert.equal(JSON.parse(readFileSync(join(dir, LEGACY_BACKUP_DIR, 'course-context.json'), 'utf8')).snippets.length, 2)

      // Opening again changes nothing (idempotent)
      const again = new CourseModel(dir)
      assert.equal(again.migration!.migrated, false)
      assert.equal(again.sources.listForCourse('ECON 210').length, 1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }

    // A damaged old file stays where it was, and the rest still comes over
    const dir2 = mkdtempSync(join(tmpdir(), 'af-course-migrate-'))
    try {
      writeLegacy(dir2)
      writeFileSync(join(dir2, 'course-map.json'), '{"courses": [not json')
      const model = new CourseModel(dir2)
      assert.equal(model.migration!.problems.length, 1)
      assert.ok(existsSync(join(dir2, 'course-map.json')), 'the unreadable file is left for the student')
      assert.equal(model.sources.listForCourse('ECON 210').length, 1)
      assert.equal(model.concepts.load('ECON 210')!.studentNotes.length, 1)
    } finally {
      rmSync(dir2, { recursive: true, force: true })
    }

    // A half-finished earlier move: what the model already holds wins, the rest is added
    const dir3 = mkdtempSync(join(tmpdir(), 'af-course-migrate-'))
    try {
      writeLegacy(dir3)
      const first = new CourseModel(dir3)
      first.routes.update('course_1', { workLabel: 'Edited after the move' })
      // an old file turns up again (a restored backup)
      writeFileSync(join(dir3, 'course-map.json'), JSON.stringify({ version: 1, courses: [{ id: 'course_1', name: 'ECON 210', portalDomain: 'lms.test', courseUrl: 'https://lms.test/c/210', location: 'course-page', workUrl: 'https://lms.test/c/210', enabled: true, needsSignIn: false, lastCheckedAt: NOW, lastFoundCount: 2 }, { id: 'course_2', name: 'ART 100', portalDomain: 'lms.test', courseUrl: 'https://lms.test/c/100', location: 'course-page', workUrl: 'https://lms.test/c/100', enabled: true, needsSignIn: false, lastCheckedAt: NOW, lastFoundCount: 0 }] }))
      const second = new CourseModel(dir3)
      assert.equal(second.routes.findById('course_1')!.workLabel, 'Edited after the move', 'the model\'s own newer record is not overwritten')
      assert.ok(second.routes.findById('course_2'), 'the missing record is added')
      assert.ok(readdirSync(join(dir3, LEGACY_BACKUP_DIR)).includes('course-map.json.2'), 'a second backup does not overwrite the first')
    } finally {
      rmSync(dir3, { recursive: true, force: true })
    }
  }
}
