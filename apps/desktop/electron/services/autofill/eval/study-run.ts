/**
 * Runs one study eval case through the product's own path: the Course Model reads the case's text, the
 * Study service writes the exam's practice with the real question writer and checks, and the questions it
 * kept are read back from the practice store. The writer's model request is answered here, from the
 * case's cassette, through the router's eval seam (llm-router.ts `setLlmInterceptor`); nothing is sent.
 * Its endpoint points at a closed port as well, so a request that got past the seam would fail rather
 * than reach a model. Runs in a plain Node process, no app window. See eval/study-eval.ts.
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setLlmInterceptor, type LlmJsonRequest, type LlmJsonResponse } from '../llm-router'
import { CourseModel } from '../portal/course-model/course-model'
import { createModelDistiller } from '../portal/course-model/model-distiller'
import type { CourseTree } from '../portal/course/course-source'
import { PracticeStore } from '../portal/study/practice/practice-store'
import { createPracticeWriter } from '../portal/study/practice/question-writer'
import { StudyService } from '../portal/study/study-service'
import { failedStudyCase, scoreStudyCase, studyRequestHash, type StudyCaseResult, type StudyCassette, type StudyEvalCase, type StudyQuestionFact, type StudyRunFacts } from './study-eval'

/** Monday 2031-03-03, 09:00 local: a date no real course is on, so the exam is always ten days out. */
const NOW = new Date(2031, 2, 3, 9, 0).getTime()
const DAY = 86_400_000
const pad = (n: number): string => String(n).padStart(2, '0')
const localAt = (ms: number): string => {
  const d = new Date(ms)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}
const DEAD_ENDPOINT = 'http://127.0.0.1:9'
/** Questions of the quiz the case's coverage is read from: the quiz's largest size. */

export interface StudyRunOptions {
  /** Record mode: a request the cassette lacks goes here and its answer is saved. Absent: replay only. */
  live?: (req: LlmJsonRequest) => Promise<LlmJsonResponse>
  signal?: AbortSignal
}

/** The quiz page of a course that states it: a dated quiz node, as a school's course data lists it. */
const EXAM_NODE_ID = 'quiz:eval-exam'

function treeOf(c: StudyEvalCase): { tree: CourseTree; nodeText: Map<string, { title: string; text: string }> } {
  const nodes: CourseTree['nodes'] = []
  const nodeText = new Map<string, { title: string; text: string }>()
  c.units.forEach((u, i) => {
    nodes.push({ id: `unit${i}`, parentId: null, kind: 'module', title: u.title, order: i, readable: false })
    u.sources.forEach((s, j) => {
      const id = `file:u${i}s${j}`
      nodes.push({ id, parentId: `unit${i}`, kind: 'file', title: s.title, order: j, readable: true })
      nodeText.set(id, { title: s.title, text: s.text })
    })
  })
  if (c.exam.about) nodes.push({ id: EXAM_NODE_ID, parentId: null, kind: 'quiz', title: c.exam.title, order: c.units.length, readable: false, description: c.exam.about, dueAt: localAt(NOW + 10 * DAY) })
  return { tree: { version: 1, sourceId: 'eval', courseName: c.course, courseUrl: 'https://lms.eval.test/course', readAt: NOW, nodes }, nodeText }
}

/** The concepts the Course Model reads from the case's text: how a cassette names the concept of each question. */
export async function studyConceptsOf(c: StudyEvalCase): Promise<Array<{ id: string; title: string }>> {
  const dir = mkdtempSync(join(tmpdir(), 'af-eval-study-'))
  try {
    const model = new CourseModel(dir)
    const { tree, nodeText } = treeOf(c)
    model.tree.saveTree(tree)
    for (const [nodeId, t] of nodeText) model.tree.saveItem(c.course, { nodeId, doc: { text: t.text, quality: 'text', kind: 'pdf', byteLength: t.text.length } })
    await model.refresh(c.course)
    return (model.concepts.load(c.course)?.entries ?? []).map((e) => ({ id: e.id, title: e.title }))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

export async function runStudyCase(c: StudyEvalCase, cassette: StudyCassette, opts: StudyRunOptions = {}): Promise<{ result: StudyCaseResult; cassette: StudyCassette; facts?: StudyRunFacts }> {
  const dir = mkdtempSync(join(tmpdir(), 'af-eval-study-'))
  const ctl = new AbortController()
  const saved: StudyCassette = { version: 1, entries: { ...cassette.entries }, ...(cassette.fixed !== undefined ? { fixed: cassette.fixed } : {}) }
  let requests = 0
  let misses = 0
  let live = 0
  try {
    const base = join(dir, 'app')
    mkdirSync(base, { recursive: true })
    const model = new CourseModel(base)
    const { tree, nodeText } = treeOf(c)
    model.tree.saveTree(tree)
    for (const [nodeId, t] of nodeText) model.tree.saveItem(c.course, { nodeId, doc: { text: t.text, quality: 'text', kind: 'pdf', byteLength: t.text.length } })

    // With the student's key the app reads each source with the model before it writes any practice, so the
    // course's concepts are the model's; both kinds of request are answered from the cassette
    let writing = false
    setLlmInterceptor(async (req) => {
      if (writing) requests++
      const hash = studyRequestHash(req)
      let text = saved.entries[hash]?.responseText ?? saved.fixed
      let from = 'eval-cassette'
      if (text === undefined && opts.live) {
        const res = await opts.live(req)
        live++
        text = res.text
        from = res.model
        saved.entries[hash] = { responseText: text, recordedAt: new Date().toISOString() }
      }
      if (text === undefined) {
        misses++
        text = JSON.stringify({ questions: [] })
      }
      return { text, provider: 'gemini', model: from, finishReason: 'STOP', usedBackup: false }
    })
    await model.refresh(c.course, { modelDistiller: createModelDistiller({ apiKey: 'AIzaEVAL-placeholder-not-a-real-key', signal: opts.signal ?? ctl.signal, pauseOnRateLimit: false, endpointOverride: { gemini: DEAD_ENDPOINT } }) })
    writing = true

    const examItem = { id: 'eval-exam', title: c.exam.title, course: c.course, itemType: 'Assignment', bucket: 'task' as const, status: 'pending' as const, dueAt: localAt(NOW + 10 * DAY) }
    const study = new StudyService({
      baseDir: base,
      model,
      checklist: () => [examItem],
      sheetsDir: (name) => join(base, 'sheets', name),
      now: () => NOW,
      practiceWriter: () => createPracticeWriter({ apiKey: 'AIzaEVAL-placeholder-not-a-real-key', signal: opts.signal ?? ctl.signal, pauseOnRateLimit: false, endpointOverride: { gemini: DEAD_ENDPOINT } })
    })
    const exam = (await study.overview()).exams[0]
    if (!exam) throw new Error('the exam did not reach the study plan')
    // The quiz a student is handed (as long as the test says it is), and the practice set the engine can draw on for the
    // test, which is what the test's topics are measured against: a ten-question test cannot show fourteen topics
    const quiz = await study.practiceQuiz({ course: c.course, examId: exam.id })
    const pool = await study.practiceQuiz({ course: c.course, examId: exam.id, size: 30 })

    const sources = new Map(model.learnableSources(c.course).map((s) => [s.sourceId, s.text]))
    const conceptTitle = new Map((model.concepts.load(c.course)?.entries ?? []).map((e) => [e.id, e.title]))
    const data = new PracticeStore(base).load(c.course)
    const questions: StudyQuestionFact[] = []
    let written = 0
    let droppedNoAnchor = 0
    let droppedOther = 0
    for (const u of Object.values(data.units)) {
      if (u.asked) {
        written += u.written
        droppedNoAnchor += u.droppedNoAnchor
        droppedOther += u.droppedOther
      }
      for (const i of u.items) questions.push({ id: i.id, madeBy: i.madeBy, format: i.format, anchor: i.anchor, sourceText: sources.get(i.sourceId) ?? '', answer: i.answer, stem: i.stem, ...(i.choices ? { choices: i.choices } : {}), explanation: i.explanation, sourceTitle: i.sourceTitle, conceptTitle: conceptTitle.get(i.conceptId) ?? '' })
    }
    const facts: StudyRunFacts = {
      questions,
      quizConcepts: pool.questions.map((q) => q.conceptTitle),
      quizIds: pool.questions.map((q) => q.id),
      handedIds: quiz.questions.map((q) => q.id),
      written,
      droppedNoAnchor,
      droppedOther,
      writerRequests: requests,
      cassetteMisses: misses,
      liveCalls: live
    }
    return { result: scoreStudyCase(c, facts), cassette: saved, facts }
  } catch (err) {
    return { result: failedStudyCase(c, err), cassette: saved }
  } finally {
    setLlmInterceptor(null)
    ctl.abort()
    rmSync(dir, { recursive: true, force: true })
  }
}
