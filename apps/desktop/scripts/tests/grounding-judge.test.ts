/**
 * Grounding judge (portal/fallback/grounding-judge.ts): answer parsing, the rule guard rails around the
 * judge's choice, bench noise scoring, and a full offline run over a synthetic course where the rule
 * lookup only reaches a to-do list and the judge sends the navigator for the lecture two folders deep.
 */
import { CourseModel } from '../../electron/services/autofill/portal/course-model/course-model'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CourseCaptureStore, createReplayBrowser, type ReplayMiss } from '../../electron/services/autofill/bench/course-capture'
import { noiseOf, runGroundingCase } from '../../electron/services/autofill/bench/grounding-batch'
import { clearReplayServing, makeReplayWindow, setReplayServing } from '../../electron/services/autofill/bench/replay-session'
import { runCourseNavigatorLoop, type AiCourseNavigator, type NavigatorDecision } from '../../electron/services/autofill/portal/fallback/ai-course-navigator'
import { type CourseContextSnippet } from '../../electron/services/autofill/portal/course-model/source-store'
import {
  applyJudgeGuardRails,
  buildJudgePrompt,
  parseJudgeVerdict,
  type GroundingJudge,
  type JudgeRequest
} from '../../electron/services/autofill/portal/fallback/grounding-judge'
import type { TestSuite } from './suites'

const page = (url: string, title: string, body: string): string =>
  JSON.stringify({ url, title, html: `<!DOCTYPE html><html><head><title>${title}</title></head><body>${body}</body></html>`, frames: [] })

const snip = (id: string, title: string, excerpt: string, kind = 'reading'): CourseContextSnippet => ({
  id,
  courseKey: 'k',
  courseName: 'C',
  title,
  sourceKind: kind as CourseContextSnippet['sourceKind'],
  excerpt,
  keywords: [],
  fetchedAt: Date.now()
})

const LONG = 'Price discrimination separates markets by willingness to pay and prevents resale. '.repeat(30)

export const suite: TestSuite = {
  name: 'Grounding judge (parse, guard rails, noise, judged offline lookup)',
  run: async (ctx) => {
    // ── Parse ──
    const shown = [
      { id: 'a', title: 'To-Do', kind: 'reading', chars: 300, preview: '' },
      { id: 'b', title: 'Unit 6 Lecture', kind: 'slides', chars: 6000, preview: '' }
    ]
    assert.deepEqual(parseJudgeVerdict('```json\n{"enough":false,"use":[2,2,9,"1"],"lookFor":["Unit 6 reading","x"],"reason":"r"}\n```', shown), {
      enough: false,
      use: ['b', 'a'],
      lookFor: ['Unit 6 reading'],
      reason: 'r'
    })
    assert.equal(parseJudgeVerdict('{"use":[1]}', shown), null, 'no enough flag')
    assert.equal(parseJudgeVerdict('not json', shown), null)
    const built = buildJudgePrompt({ assignmentTitle: 'Week 6 post', prompt: 'Use the Week 6 lecture', courseWide: false, sources: [] })
    assert.match(built.promptText, /Collected sources: none yet/)

    // ── Guard rails ──
    const self = snip('s', 'Unit 6: An example (Discussion)', LONG)
    const lecture6 = snip('l6', 'Unit 6 Lecture: Pricing', LONG, 'slides')
    const lecture3 = snip('l3', 'Unit 3 Lecture: Demand', LONG, 'slides')
    const todo = snip('t', 'Unit 6 To-Do List', 'Read the lecture. Post by Friday.')
    const saved = [self, lecture6, lecture3, todo]
    const isSelf = (s: CourseContextSnippet): boolean => s.id === 's'
    assert.deepEqual(
      applyJudgeGuardRails({ useIds: ['s', 'l3'], saved, isSelf, namedUnitSources: [lecture6], courseWide: false })?.map((s) => s.id),
      ['l3', 'l6'],
      "own page dropped; the named unit's lecture kept even though the judge left it out"
    )
    assert.deepEqual(
      applyJudgeGuardRails({ useIds: ['l6'], saved, isSelf, namedUnitSources: [], courseWide: true })?.map((s) => s.id),
      ['l6', 'l3'],
      'whole-course prompt keeps a second unit'
    )
    assert.equal(applyJudgeGuardRails({ useIds: ['s'], saved, isSelf, namedUnitSources: [], courseWide: false }), null, 'nothing usable → rules')
    const shell6 = snip('sh6', 'Unit 6: Lecture Video and Slides', 'Watch the video. Slides below.')
    assert.deepEqual(
      applyJudgeGuardRails({ useIds: ['l6', 'sh6'], saved: [...saved, shell6], isSelf, namedUnitSources: [], courseWide: false })?.map((s) => s.id),
      ['l6'],
      'thin page beside the same unit\'s deck dropped'
    )
    assert.deepEqual(
      applyJudgeGuardRails({ useIds: ['sh6'], saved: [shell6], isSelf, namedUnitSources: [], courseWide: false })?.map((s) => s.id),
      ['sh6'],
      'kept when it is all there is'
    )

    // ── Bench noise ──
    const titles = ['Week 16: What Was Your Biggest Takeaway?', 'Final Project']
    assert.equal(noiseOf({ title: 'Week 16: What Was Your Biggest Takeaway?', kind: 'reading', excerpt: LONG }, 'Final Project', titles), 'other assignment')
    assert.equal(noiseOf({ title: 'Week 6 To-Do List', kind: 'reading', excerpt: LONG }, 'Final Project', titles), 'to-do/list page')
    assert.equal(noiseOf({ title: 'Week 6 Overview', kind: 'reading', excerpt: 'short' }, 'Final Project', titles), 'thin page')
    assert.equal(noiseOf({ title: 'Week 6 Lecture Slides', kind: 'slides', excerpt: LONG }, 'Final Project', titles), null)
    assert.equal(noiseOf({ title: 'Final Project Guidelines', kind: 'reading', excerpt: LONG }, 'Final Project', titles), null, 'its own instructions doc is material')

    // ── Judged offline run: rules reach only the to-do list; the judge sends the navigator deeper ──
    const dir = mkdtempSync(join(tmpdir(), 'grounding-judge-'))
    try {
      ctx.step?.('judged offline run')
      const base = 'https://lms.example.edu/course/42'
      const store = new CourseCaptureStore(dir, {
        course: 'ECON 101',
        courseUrl: `${base}/home`,
        assignments: [{ id: 'u6', title: 'Unit 6: An example of price discrimination (Discussion)', url: `${base}/disc/6`, isDeliverable: false }]
      })
      store.putPage(
        `${base}/disc/6`,
        page(`${base}/disc/6`, 'Unit 6 discussion', '<h1>Unit 6: An example of price discrimination (Discussion)</h1><p>Using the Unit 6 lecture, describe a real example of price discrimination in tourism and explain how the firm separates its markets.</p>')
      )
      store.putPage(`${base}/home`, page(`${base}/home`, 'Course home', `<main><a href="${base}/content">Content</a><a href="${base}/grades">Grades</a><p>${'Welcome to ECON 101. '.repeat(20)}</p></main>`))
      store.putPage(
        `${base}/content`,
        page(`${base}/content`, 'Content', `<main><ul><li><a href="${base}/content/todo6">Unit 6 To-Do List</a></li><li><a href="${base}/content/readings">Readings</a></li></ul></main>`)
      )
      store.putPage(`${base}/content/todo6`, page(`${base}/content/todo6`, 'To-Do', `<main><p>${'Unit 6 to-do: read the lecture notes, post your example by Friday, reply to two classmates. '.repeat(4)}</p></main>`))
      store.putPage(`${base}/content/readings`, page(`${base}/content/readings`, 'Readings', `<main><ul><li><a href="${base}/content/readings/b">Part B</a></li></ul></main>`))
      store.putPage(`${base}/content/readings/b`, page(`${base}/content/readings/b`, 'Part B', `<main><ul><li><a href="${base}/content/readings/b/u6">Unit 6 Lecture Notes: Pricing Strategies</a></li></ul></main>`))
      store.putPage(`${base}/content/readings/b/u6`, page(`${base}/content/readings/b/u6`, 'Unit 6', `<main><h1>Unit 6 Lecture Notes</h1><p>${LONG}</p></main>`))
      store.save()

      // Scripted navigator: acts only on the judge's request, follows labels the way a model would
      const prompts: string[] = []
      const decide = async ({ promptText }: { promptText: string }): Promise<NavigatorDecision> => {
        prompts.push(promptText)
        const n = (re: RegExp): number => Number((promptText.split('\n').find((l) => /^\d+\. \[/.test(l) && re.test(l)) || '0').split('.')[0])
        if (/find these first: Course syllabus/.test(promptText)) {
          if (n(/Course Syllabus/)) return { action: 'open', element: 0, documents: [n(/Course Syllabus/)], reason: 'the syllabus' }
          if (n(/\] Content/)) return { action: 'click', element: n(/\] Content/), documents: [], reason: 'toward it' }
          return { action: 'stop', element: 0, documents: [], reason: 'none' }
        }
        if (n(/Unit 6 Lecture Notes/)) return { action: 'open', element: 0, documents: [n(/Unit 6 Lecture Notes/)], reason: 'the lecture' }
        for (const re of [/Part B/, /Readings/, /\] Content/]) if (n(re)) return { action: 'click', element: n(re), documents: [], reason: 'toward it' }
        return { action: 'stop', element: 0, documents: [], reason: 'none' }
      }
      const aiNavigator: AiCourseNavigator = (p) => (p.lookingFor?.length ? runCourseNavigatorLoop({ ...p, decide, settleMs: 0 }) : Promise.resolve([]))
      const judgeCalls: JudgeRequest[] = []
      const groundingJudge: GroundingJudge = async (req) => {
        judgeCalls.push(req)
        const lec = req.sources.find((s) => /Lecture Notes/.test(s.title))
        return lec
          ? { enough: true, use: [lec.id], lookFor: [], reason: 'the lecture covers it' }
          : { enough: false, use: [], lookFor: ['Unit 6 lecture notes'], reason: 'only a to-do list so far' }
      }

      const misses: ReplayMiss[] = []
      const replay = createReplayBrowser({ store: new CourseCaptureStore(dir), makeWindow: makeReplayWindow, setServing: setReplayServing, misses })
      try {
        const res = await runGroundingCase({
          browser: replay,
          fromTab: { appName: 'replay', engine: 'chromium', windowId: 'replay', tabId: '0', url: `${base}/home`, title: '' },
          assignment: store.index.assignments[0],
          course: 'ECON 101',
          courseUrl: `${base}/home`,
          store: new CourseModel(null).sources,
          signal: new AbortController().signal,
          aiNavigator,
          groundingJudge,
          otherAssignmentTitles: store.index.assignments.map((a) => a.title)
        })
        const why = `${res.reasons.join('; ')} | log: ${res.log.join(' / ')}`
        assert.equal(res.verdict, 'PASS', why)
        assert.deepEqual(res.sources.map((s) => s.title), ['Unit 6 Lecture Notes: Pricing Strategies'], `only the lecture, no to-do list | ${why}`)
        assert.equal(res.judge?.lookups, 1, why)
        assert.equal(res.judge?.enough, true)
        assert.ok(judgeCalls.length >= 2 && judgeCalls.length <= 3, `bounded judge calls: ${judgeCalls.length}`)
        assert.ok(prompts.some((p) => /Still needed — find these first: Unit 6 lecture notes/.test(p)), 'the navigator is told what is missing')
        assert.ok(judgeCalls.every((r) => !r.sources.some((s) => /An example of price discrimination/.test(s.title))), "the judge never sees the assignment's own page as a source")
      } finally {
        replay.closeAll()
        clearReplayServing()
      }

      // A judge that stays "not enough" and leaves out what its own lookup found (live ECON 320 final
      // project): the content it asked for still reaches the writer. The prompt names no unit, so the
      // named-unit guard rail can't be what keeps it.
      ctx.step?.('stubborn judge')
      const reflect = { id: 'r7', title: 'Pricing project', url: `${base}/disc/7`, isDeliverable: true }
      const store2 = new CourseCaptureStore(dir)
      store2.index.assignments.push(reflect)
      // The course home now links the syllabus: a project reads it first so the judge knows the weeks
      store2.putPage(`${base}/home`, page(`${base}/home`, 'Course home', `<main><a href="${base}/content">Content</a><a href="${base}/syllabus-stub">Syllabus</a><p>${'Welcome to ECON 101. '.repeat(20)}</p></main>`))
      // The home page's "Syllabus" link is a stub; the real syllabus is in the content list
      store2.putPage(`${base}/syllabus-stub`, page(`${base}/syllabus-stub`, 'Syllabus', `<main><p>${'See the syllabus in Content. '.repeat(10)}</p></main>`))
      store2.putPage(`${base}/content`, page(`${base}/content`, 'Content', `<main><ul><li><a href="${base}/content/todo6">Unit 6 To-Do List</a></li><li><a href="${base}/content/readings">Readings</a></li><li><a href="${base}/syllabus">ECON 101 Course Syllabus</a></li></ul></main>`))
      store2.putPage(
        `${base}/syllabus`,
        page(`${base}/syllabus`, 'Syllabus', `<main><h1>ECON 101 Syllabus</h1>${Array.from({ length: 16 }, (_, i) => `<p>Week ${i + 1}: Topic ${i + 1} — markets, prices and policy in tourism economics, readings and lecture slides for the week.</p>`).join('')}<p>${'Grading, attendance and late work policies apply to all assignments in this course. '.repeat(10)}</p></main>`)
      )
      store2.putPage(reflect.url, page(reflect.url, 'Pricing project', '<h1>Pricing project</h1><p>Describe how a tour operator could charge different customers different prices, using what we covered in class.</p>'))
      store2.save()
      const outlines: string[] = []
      const stubborn: GroundingJudge = async (req) => {
        outlines.push(req.courseOutline || '')
        return { enough: false, use: [], lookFor: ['Unit 6 lecture notes'], reason: 'never satisfied' }
      }
      const replay2 = createReplayBrowser({ store: new CourseCaptureStore(dir), makeWindow: makeReplayWindow, setServing: setReplayServing, misses: [] })
      try {
        const res = await runGroundingCase({
          browser: replay2,
          fromTab: { appName: 'replay', engine: 'chromium', windowId: 'replay', tabId: '0', url: `${base}/home`, title: '' },
          assignment: reflect,
          course: 'ECON 101',
          courseUrl: `${base}/home`,
          store: new CourseModel(null).sources,
          signal: new AbortController().signal,
          aiNavigator,
          groundingJudge: stubborn
        })
        const why = `${res.reasons.join('; ')} | log: ${res.log.join(' / ')}`
        assert.ok(res.sources.some((s) => /Unit 6 Lecture Notes/.test(s.title)), `requested content kept | ${why}`)
        assert.ok((res.judge?.lookups ?? 0) >= 1 && (res.judge?.calls ?? 0) <= 3, why)
        assert.ok(outlines.length > 0 && /Week 7: Topic 7/.test(outlines[0]), `the judge's first call already has the syllabus outline | ${why}`)
      } finally {
        replay2.closeAll()
        clearReplayServing()
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
}
