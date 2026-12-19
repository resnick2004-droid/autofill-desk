/**
 * Unit tests for S1 Shared Course Brain (portal/course-model/concept-store.ts).
 * Zero network / API calls; runs in an isolated temp folder.
 */
import { CourseModel } from '../../electron/services/autofill/portal/course-model/course-model'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { CourseTree } from '../../electron/services/autofill/portal/course/course-source'
import { distillSourceDeterministic, splitIntoPages, verifyDistilledDrafts } from '../../electron/services/autofill/portal/course-model/concept-distill'
import { formatKnowledgeContextBlock, queryCourseKnowledge } from '../../electron/services/autofill/portal/course-model/concept-query'
import type { TestSuite } from './suites'

export const suite: TestSuite = {
  name: 'course-knowledge (S1 Course Brain)',
  async run() {
    const dir = mkdtempSync(join(tmpdir(), 'af-course-brain-'))
    try {
      // 1. Page splitting preserves explicit page & slide markers
      const paged = splitIntoPages(
        '--- Page 1 ---\nPrice Elasticity: measures responsiveness of quantity demanded.\n--- Page 2 ---\nPED = (%ΔQ) / (%ΔP)\n'
      )
      assert.equal(paged.length, 2)
      assert.equal(paged[0].page, 1)
      assert.equal(paged[1].page, 2)

      // 2. Deterministic distillation extracts formulas, definitions, worked examples, exam cues & arguments with page numbers
      const quantText = [
        '--- Page 1 ---',
        '# Consumer Theory and Elasticity',
        'Consumers allocate limited income to maximize utility subject to a budget constraint.',
        'Price Elasticity of Demand: the percentage change in quantity demanded divided by the percentage change in price.',
        'PED = (%ΔQ) / (%ΔP)',
        'Use midpoint formula when computing arc elasticity between two price points.',
        '--- Page 2 ---',
        'Worked Example 1: Price rises from $10 to $12 and quantity falls from 100 to 80 units. Midpoint PED = -1.22.',
        'Exam Topic: Midterm will test elasticity calculation and total revenue effects.',
        'MC = dTC / dQ'
      ].join('\n')

      const quantDrafts = distillSourceDeterministic({
        sourceId: 'file:week3-slides',
        title: 'Week 3 Slides — Elasticity',
        text: quantText,
        unitId: 'module:week3',
        unitTitle: 'Week 3: Elasticity'
      })
      assert.ok(quantDrafts.some((d) => d.kind === 'formula' && d.title.includes('PED') && d.page === 1), 'extracts PED formula on page 1')
      assert.ok(quantDrafts.some((d) => d.kind === 'formula' && d.title.includes('MC') && d.page === 2), 'extracts MC formula on page 2')
      assert.ok(quantDrafts.some((d) => d.kind === 'definition' && d.title.includes('Price Elasticity') && d.page === 1), 'extracts definition')
      assert.ok(quantDrafts.some((d) => d.kind === 'worked-example' && d.page === 2), 'extracts worked example')
      assert.ok(quantDrafts.some((d) => d.kind === 'exam-topic' && d.page === 2), 'extracts exam topic')

      // 3. Model-distilled drafts are verified against real source text (hallucinations rejected)
      const verified = verifyDistilledDrafts(
        { sourceId: 'file:week3-slides', title: 'Week 3 Slides — Elasticity', text: quantText },
        [
          {
            kind: 'formula',
            title: 'Price Elasticity of Demand',
            summary: 'Ratio of percentage change in quantity demanded to percentage change in price.',
            detail: 'PED = (%ΔQ) / (%ΔP)',
            page: 1,
            anchor: 'PED = (%ΔQ) / (%ΔP)'
          },
          {
            kind: 'concept',
            title: 'Quantum Chromodynamics',
            summary: 'Quarks interact via gluon exchange inside baryons and mesons.',
            page: 9,
            anchor: 'gluon exchange'
          }
        ]
      )
      assert.equal(verified.length, 1)
      assert.equal(verified[0].title, 'Price Elasticity of Demand')

      // 4. Atomic disk persistence, incremental content-hash skip, and stale-source replacement
      const store = new CourseModel(dir).concepts
      const first = await store.indexSource('ECON 321', {
        sourceId: 'file:week3-slides',
        title: 'Week 3 Slides — Elasticity',
        text: quantText,
        unitId: 'module:week3',
        unitTitle: 'Week 3: Elasticity'
      })
      assert.equal(first.indexed, true)
      assert.ok(first.addedEntries >= 4)
      assert.ok(first.index.subjectSignals.includes('quantitative'), 'infers quantitative subject signal')

      const second = await store.indexSource('ECON 321', {
        sourceId: 'file:week3-slides',
        title: 'Week 3 Slides — Elasticity',
        text: quantText,
        unitId: 'module:week3',
        unitTitle: 'Week 3: Elasticity'
      })
      assert.equal(second.indexed, false, 'skips unchanged source via contentHash')

      // Re-index same sourceId with updated content -> old citations removed
      const updated = await store.indexSource('ECON 321', {
        sourceId: 'file:week3-slides',
        title: 'Week 3 Slides — Elasticity',
        text: '--- Page 1 ---\nCross-Price Elasticity: measures how demand for good A responds to price changes in good B.\nXED = (%ΔQa) / (%ΔPb)\n',
        unitId: 'module:week3',
        unitTitle: 'Week 3: Elasticity'
      })
      assert.equal(updated.indexed, true)
      assert.ok(updated.index.entries.some((e) => e.title.includes('Cross-Price')), 'new entry indexed')
      assert.ok(!updated.index.entries.some((e) => e.title === 'PED'), 'stale entry removed when source changes')

      // 5. Direct ingestion from TreeStore (groups under parent module, skips hidden & checklist)
      const snapshots = new CourseModel(dir).tree
      const tree: CourseTree = {
        version: 1,
        sourceId: 'd2l',
        courseName: 'ECON 361',
        courseUrl: 'https://lms.test/courses/361',
        readAt: Date.now(),
        nodes: [
          { id: 'mod:6', parentId: null, kind: 'module', title: 'Week 6: Care Economy', order: 0, readable: false },
          {
            id: 'file:folbre',
            parentId: 'mod:6',
            kind: 'file',
            title: 'Folbre — Who Pays for the Kids',
            order: 0,
            readable: true
          },
          {
            id: 'chk:6',
            parentId: 'mod:6',
            kind: 'checklist',
            title: 'Week 6 Self-Tracking Checklist',
            order: 1,
            readable: true,
            description: 'Check off when you finish reading everything this week for your own progress.'
          },
          {
            id: 'file:hidden',
            parentId: 'mod:6',
            kind: 'file',
            title: 'Instructor Answer Key (Hidden)',
            order: 2,
            readable: true,
            hidden: true
          }
        ]
      }
      snapshots.saveTree(tree)
      snapshots.saveItem('ECON 361', {
        nodeId: 'file:folbre',
        readAt: Date.now(),
        doc: {
          text: [
            '--- Page 4 ---',
            'Social Reproduction: the unpaid labor of raising children and sustaining households that markets depend on.',
            'Folbre argues that unpaid care labor subsidizes formal market production while remaining invisible in GDP accounting.',
            'In contrast to neoclassical models, feminist economics demonstrates that household bargaining power shapes resource allocation.'
          ].join('\n'),
          quality: 'text',
          kind: 'pdf',
          byteLength: 512
        }
      })
      snapshots.saveItem('ECON 361', {
        nodeId: 'file:hidden',
        readAt: Date.now(),
        doc: {
          text: 'Hidden Exam Key: secret answer that must never be indexed because the node is hidden.',
          quality: 'text',
          kind: 'pdf',
          byteLength: 100
        }
      })

      const ingested = await store.ingestSources('ECON 361', store.sourceInputsFromTree('ECON 361'))
      assert.equal(ingested.sourcesIndexed, 1, 'ingests only visible non-checklist readable source')
      assert.ok(ingested.index)
      assert.ok(ingested.index.entries.every((e) => e.unitId === 'mod:6' && e.unitTitle === 'Week 6: Care Economy'))
      assert.ok(ingested.index.subjectSignals.includes('reading-heavy'), 'infers reading-heavy DNA from arguments')
      assert.ok(!ingested.index.entries.some((e) => e.title.includes('Hidden')), 'hidden node excluded')

      // 6. Student notes + BM25 query + starred boost + budgeted context block
      store.upsertStudentNote('ECON 361', {
        title: 'Professor midterm emphasis',
        body: 'Prof stressed connecting Folbre unpaid care work to GDP invisibility on Essay Question 2.',
        unitId: 'mod:6',
        unitTitle: 'Week 6: Care Economy'
      })
      const reloaded = store.load('ECON 361')!
      assert.ok(reloaded)
      const defEntry = reloaded.entries.find((e) => e.kind === 'definition')
      assert.ok(defEntry)
      store.toggleStar('ECON 361', defEntry!.id, true)

      const qRes = queryCourseKnowledge(store.load('ECON 361')!, {
        query: 'unpaid care labor GDP social reproduction',
        unitId: 'mod:6',
        limit: 5
      })
      assert.ok(qRes.hits.length >= 2)
      assert.equal(qRes.studentNotes.length, 1)
      assert.ok(qRes.hits[0].matchedTerms.length >= 1)

      const block = formatKnowledgeContextBlock(qRes, 900)
      assert.ok(block.length <= 900, 'strictly respects maxChars budget')
      assert.ok(block.includes('Student Course Notes'), 'student note appears in formatted block')
      assert.ok(block.includes('[Source: Folbre — Who Pays for the Kids p.4]'), 'preserves page-level citation')
      assert.ok(block.indexOf('Student Course Notes') < block.indexOf('Distilled Course Knowledge'), 'student notes prioritized first')

      // 7. Corrupt JSON on disk returns null gracefully
      mkdirSync(join(dir, 'course-model', 'broken-101'), { recursive: true })
      writeFileSync(join(dir, 'course-model', 'broken-101', 'model.json'), '{not valid json', 'utf8')
      assert.equal(store.load('BROKEN 101'), null)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
}

