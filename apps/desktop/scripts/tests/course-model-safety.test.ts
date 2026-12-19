/**
 * What the Course Model must never do to a student's own work while it learns a course (review of NOT-5):
 * write over a note saved during a model call, mark a failed call as answered, lose later pages of a long
 * document, forget a document whose saved text was cleared by a re-read, or distil one course twice at once.
 * A scripted distiller stands in for the model; no network.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DistilledDraftEntry, KnowledgeSourceInput, ModelDistillerFn } from '../../electron/services/autofill/portal/course-model/concept-types'
import { CourseModel } from '../../electron/services/autofill/portal/course-model/course-model'
import type { CourseTree } from '../../electron/services/autofill/portal/course/course-source'
import type { TestSuite } from './suites'

const COURSE = 'PHYS 101'
const UNIT_TEXT = (n: number): string => `--- Page 1 ---\nKinetic Energy ${n}: the energy a body has because it moves, equal to half its mass times its speed squared.`

function tree(readAt: number, files: string[]): CourseTree {
  return {
    version: 1,
    sourceId: 'd2l',
    courseName: COURSE,
    courseUrl: 'https://lms.test/c/101',
    readAt,
    nodes: [
      { id: 'm1', parentId: null, kind: 'module', title: 'Unit 1: Energy', order: 1, readable: false },
      ...files.map((id, i) => ({ id, parentId: 'm1', kind: 'file' as const, title: `Slides ${i + 1}`, order: i, readable: true }))
    ]
  }
}

function seed(model: CourseModel, files: string[], readAt = 1, texts: Record<string, string> = {}): void {
  model.tree.saveTree(tree(readAt, files))
  files.forEach((id, i) => {
    const text = texts[id] ?? UNIT_TEXT(i + 1)
    model.tree.saveItem(COURSE, { nodeId: id, doc: { text, quality: 'text', kind: 'pdf', byteLength: text.length } })
  })
}

/** A model that answers every source with one entry anchored on its first sentence. */
function scripted(calls: string[], during?: (s: KnowledgeSourceInput) => void): ModelDistillerFn {
  return async (source) => {
    calls.push(source.sourceId)
    await new Promise((r) => setTimeout(r, 5))
    during?.(source)
    const anchor = source.text.split('\n').find((l) => l.length > 40) ?? ''
    const drafts: DistilledDraftEntry[] = [{ kind: 'definition', title: `By model ${source.sourceId}`, summary: 'The model wrote this.', anchor: anchor.slice(0, 60) }]
    return drafts
  }
}

export const suite: TestSuite = {
  name: 'course-model safety (the student\'s own work survives learning)',
  async run() {
    const dir = mkdtempSync(join(tmpdir(), 'af-course-safety-'))
    try {
      // A note, a star and a link the student saves while the model is being waited on are still there
      const model = new CourseModel(dir)
      seed(model, ['f1', 'f2'])
      await model.refresh(COURSE)
      const entry = model.concepts.load(COURSE)!.entries[0]
      const calls: string[] = []
      await model.refresh(COURSE, {
        force: true,
        modelDistiller: scripted(calls, () => {
          model.concepts.upsertStudentNote(COURSE, { id: 'n-mid', title: 'Mid-call note', body: 'Saved while the model was thinking.' })
          model.concepts.toggleStar(COURSE, entry.id, true)
          model.linkTask(COURSE, { key: 'exam:midterm', title: 'Midterm', kind: 'exam' })
        })
      })
      const after = model.concepts.load(COURSE)!
      assert.ok(after.studentNotes.some((n) => n.id === 'n-mid'), 'a note saved during a model call is kept')
      assert.equal(after.entries.find((e) => e.id === entry.id)?.starred, true, 'a star saved during a model call is kept')
      assert.ok(after.links!.some((l) => l.key === 'exam:midterm'), 'a link saved during a model call is kept')

      // One pass per course: two askers at once cost one model call per source
      const dir2 = mkdtempSync(join(tmpdir(), 'af-course-safety-'))
      try {
        const m2 = new CourseModel(dir2)
        seed(m2, ['f1', 'f2'])
        const both: string[] = []
        const distill = scripted(both)
        await Promise.all([m2.refresh(COURSE, { modelDistiller: distill }), m2.refresh('phys 101', { modelDistiller: distill })])
        assert.deepEqual([...both].sort(), ['f1', 'f2'], 'each source is sent once however many ask')

        // A pass waiting on the model never holds up a pass without it (Study's opening, Automate's after-read pass)
        const dirW = mkdtempSync(join(tmpdir(), 'af-course-safety-'))
        try {
          const mw = new CourseModel(dirW)
          seed(mw, ['f1'])
          let release: () => void = () => undefined
          const parked = new Promise<void>((r) => (release = r))
          let reached: () => void = () => undefined
          const inModel = new Promise<void>((r) => (reached = r))
          const slow: ModelDistillerFn = async () => {
            reached()
            await parked
            return []
          }
          const withModel = mw.refresh(COURSE, { modelDistiller: slow })
          await inModel
          // a document saved while the model is parked is learned by the next rules-only asker
          mw.tree.saveTree(tree(2, ['f1', 'f2']))
          mw.tree.saveItem(COURSE, { nodeId: 'f2', doc: { text: UNIT_TEXT(2), quality: 'text', kind: 'pdf', byteLength: 80 } })
          const rules = await Promise.race([mw.refresh(COURSE), new Promise<'waited'>((r) => setTimeout(() => r('waited'), 3000))])
          assert.notEqual(rules, 'waited', 'a pass without the model does not wait for the model')
          assert.ok(mw.concepts.load(COURSE)!.entries.some((e) => e.citations.some((c) => c.sourceId === 'f2')), 'the document saved meanwhile is learned')
          release()
          await withModel
          assert.ok(mw.concepts.load(COURSE)!.sources['f2'], 'a model pass ending later does not forget a source the other pass added')
        } finally {
          rmSync(dirW, { recursive: true, force: true })
        }

        // A document whose text changed while the model read the older text keeps the newer text's concepts
        const dirT = mkdtempSync(join(tmpdir(), 'af-course-safety-'))
        try {
          const mt = new CourseModel(dirT)
          seed(mt, ['f1'])
          let free: () => void = () => undefined
          const hold = new Promise<void>((r) => (free = r))
          let inside: () => void = () => undefined
          const entered = new Promise<void>((r) => (inside = r))
          const older = mt.refresh(COURSE, {
            modelDistiller: async (src) => {
              inside()
              await hold
              const anchor = src.text.split('\n').find((l) => l.length > 40) ?? ''
              return [{ kind: 'definition', title: 'By model about older text', summary: 'Old.', anchor: anchor.slice(0, 60) }]
            }
          })
          await entered
          const newer = `--- Page 1 ---\nMomentum 9: the quantity of motion a body has, equal to its mass times its velocity, kept in every closed system.`
          mt.tree.saveItem(COURSE, { nodeId: 'f1', doc: { text: newer, quality: 'text', kind: 'pdf', byteLength: newer.length } })
          await mt.refresh(COURSE)
          free()
          await older
          const titles = mt.concepts.load(COURSE)!.entries.map((e) => e.title)
          assert.ok(!titles.includes('By model about older text'), 'an answer about older text is not written over the newer record')
          assert.ok(titles.some((t) => /momentum/i.test(t)), 'the newer text keeps its concepts')

          // The text changed and no pass without the model saved it yet: the model's answer about the new text is kept
          const dirU = mkdtempSync(join(tmpdir(), 'af-course-safety-'))
          try {
            const mu = new CourseModel(dirU)
            seed(mu, ['f1'])
            await mu.refresh(COURSE)
            mu.tree.saveItem(COURSE, { nodeId: 'f1', doc: { text: newer, quality: 'text', kind: 'pdf', byteLength: newer.length } })
            const asked: string[] = []
            await mu.refresh(COURSE, { modelDistiller: scripted(asked) })
            assert.deepEqual(asked, ['f1'], 'the changed document is asked once')
            const kept = mu.concepts.load(COURSE)!.entries.map((e) => e.title)
            assert.ok(kept.includes('By model f1'), 'its answer is kept')
            assert.ok(!kept.some((t) => /kinetic energy 1/i.test(t)), 'and the older text no longer gives concepts')
          } finally {
            rmSync(dirU, { recursive: true, force: true })
          }
        } finally {
          rmSync(dirT, { recursive: true, force: true })
        }

        // A failed call is not an answer: the source is asked again, and one failure stops the rest of the pass
        const failing: string[] = []
        const m3dir = mkdtempSync(join(tmpdir(), 'af-course-safety-'))
        try {
          const m3 = new CourseModel(m3dir)
          seed(m3, ['f1', 'f2'])
          await m3.refresh(COURSE, {
            modelDistiller: async (s) => {
              failing.push(s.sourceId)
              throw new Error('429 quota')
            }
          })
          assert.equal(failing.length, 1, 'after one failure the rest of the pass is read by rules')
          const idx = m3.concepts.load(COURSE)!
          assert.ok(idx.entries.length > 0, 'the rules still gave the course its concepts')
          assert.ok(Object.values(idx.sources).every((s) => !s.modelAsked && s.distilledBy === 'rules'), 'nothing is marked as asked')
          const later: string[] = []
          await m3.refresh(COURSE, { modelDistiller: scripted(later) })
          assert.deepEqual([...later].sort(), ['f1', 'f2'], 'both are asked once a model answers')
        } finally {
          rmSync(m3dir, { recursive: true, force: true })
        }
      } finally {
        rmSync(dir2, { recursive: true, force: true })
      }

      // A long document: the model reads its start, the rules read what is past it
      const dir4 = mkdtempSync(join(tmpdir(), 'af-course-safety-'))
      try {
        const m4 = new CourseModel(dir4)
        const long = `${UNIT_TEXT(1)}\n${'Filler sentence that teaches nothing new about the unit. '.repeat(900)}\nPotential Energy: the energy stored in a body because of where it sits in a field of force.`
        assert.ok(long.length > 40_000)
        seed(m4, ['f1'], 1, { f1: long })
        await m4.refresh(COURSE, { modelDistiller: scripted([]) })
        const titles = m4.concepts.load(COURSE)!.entries.map((e) => e.title)
        assert.ok(titles.includes('By model f1'), 'the model wrote its entry')
        assert.ok(titles.some((t) => /potential energy/i.test(t)), 'a concept stated past the model\'s reading is kept by the rules')
      } finally {
        rmSync(dir4, { recursive: true, force: true })
      }

      // A course read again clears its saved text: its concepts stay and the model is not asked again
      const dir5 = mkdtempSync(join(tmpdir(), 'af-course-safety-'))
      try {
        const m5 = new CourseModel(dir5)
        seed(m5, ['f1', 'f2'])
        const asked: string[] = []
        await m5.refresh(COURSE, { modelDistiller: scripted(asked) })
        const before = m5.concepts.load(COURSE)!.entries.length
        m5.tree.saveTree(tree(2, ['f1', 'f2'])) // a newer read: the items of the older one are gone
        m5.tree.saveItem(COURSE, { nodeId: 'f1', doc: { text: UNIT_TEXT(1), quality: 'text', kind: 'pdf', byteLength: 10 } }) // only the newest task's document is saved again
        await m5.refresh(COURSE, { modelDistiller: scripted(asked) })
        assert.equal(m5.concepts.load(COURSE)!.entries.length, before, 'the other document keeps its concepts')
        assert.deepEqual([...asked].sort(), ['f1', 'f2'], 'and nothing is asked twice')

        // A task kept by its caller, in any script, is kept with what it said, and found again when the course changes
        const link = m5.linkTask(COURSE, { key: 'exam:final', title: '期末考试 (Final)', instructions: 'Kinetic energy of a moving body', kind: 'exam' })
        assert.ok(link.conceptIds.length > 0)
        await m5.refresh(COURSE)
        const kept = m5.linkFor(COURSE, 'exam:final')!
        assert.ok(kept.conceptIds.length > 0, 'it still covers its concepts after the course is learned again')
        const other = m5.linkTask(COURSE, { title: '期末考试', kind: 'exam' })
        const other2 = m5.linkTask(COURSE, { title: '中期考试', kind: 'exam' })
        assert.notEqual(other.key, other2.key, 'two titles in another script are two tasks')
      } finally {
        rmSync(dir5, { recursive: true, force: true })
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
}
