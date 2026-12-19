/**
 * How the work is handed in, as the course data states it (portal/course/hand-in.ts), and what it
 * decides at run time: the open-writing path, a file deliverable, a quiz, or today's word rules when
 * the data says nothing. Pure checks: zero network, no model.
 */
import assert from 'node:assert/strict'
import type { CourseHandIn, PortalMissionItem } from '@copilot/shared'
import type { DomPageSnapshot } from '../../electron/services/autofill/browser/types'
import { fileKindOfTypes, handInList, handInOfKind, handInRoute, normalizeFileTypes } from '../../electron/services/autofill/portal/course/hand-in'
import { classifyWorkLaneFromMetadata, detectDeliverablePage } from '../../electron/services/autofill/portal/deliver/deliverable-engine'
import { withHandInFileTypes } from '../../electron/services/autofill/portal/deliver/stated-format'
import { detectOpenWritingTask, writingNoun } from '../../electron/services/autofill/portal/writing/open-writing'
import { deriveTaskTypes } from '../../electron/services/autofill/quality/scorecard'
import { workKindOf } from '../../src/autofill/today-model'
import type { TestSuite } from './suites'

function routeCases(): void {
  const r = (h?: CourseHandIn[]) => handInRoute(h)
  assert.equal(r(undefined), null)
  assert.equal(r([]), null)
  assert.equal(r(['text']), 'writing')
  assert.equal(r(['post']), 'writing')
  assert.equal(r(['file']), 'file')
  assert.equal(r(['quiz']), 'quiz')
  assert.equal(r(['text', 'file']), 'either')
  assert.equal(r(['file', 'post']), 'either')
  assert.equal(r(['quiz', 'text']), 'quiz', 'a quiz is never the writing path')
  assert.equal(r(['tool']), null, 'an outside tool decides nothing here')
  assert.equal(r(['none']), null)
  assert.deepEqual(handInOfKind('discussion'), ['post'])
  assert.deepEqual(handInOfKind('quiz'), ['quiz'])
  assert.equal(handInOfKind('assignment'), undefined)
  assert.deepEqual(handInList(['text', null, 'text', 'file']), ['text', 'file'])
  assert.equal(handInList([]), undefined)
  assert.deepEqual(normalizeFileTypes(['.PDF', 'pdf', '*.docx', 'not a type!', 7]), ['pdf', 'docx'])
  assert.equal(fileKindOfTypes(['pptx', 'key']), 'presentation')
  assert.equal(fileKindOfTypes(['mp4', 'mov']), 'recording')
  assert.equal(fileKindOfTypes(['pdf', 'pptx']), null)
}

function writingDecision(): void {
  // Titles the word rules call writing, not writing, and silent: the hand-in decides each
  const silent = 'Week 3 — Module 2'
  assert.equal(detectOpenWritingTask({ title: silent }).isWriting, false, 'no course data: the words say nothing, not writing')
  const typed = detectOpenWritingTask({ title: silent, handIn: ['text'] })
  assert.equal(typed.isWriting, true)
  assert.equal(typed.kind, 'response', 'typed text with no word kind is one written response')
  assert.equal(writingNoun(typed), 'written response')
  assert.equal(detectOpenWritingTask({ title: 'Reflection 4', handIn: ['text'] }).kind, 'reflection', 'a word kind that fits typed text is kept')
  assert.equal(detectOpenWritingTask({ title: 'Week 5 Discussion', handIn: ['text'] }).kind, 'response', 'typed text is not a discussion post')
  assert.notEqual(detectOpenWritingTask({ title: 'Short answer: define X', handIn: ['text'] }).kind, 'short-answer', 'never the multi-question kind')
  const post = detectOpenWritingTask({ title: silent, handIn: ['post'] })
  assert.equal(post.isWriting, true)
  assert.equal(post.kind, 'discussion')
  assert.equal(detectOpenWritingTask({ title: 'Reply to two classmates', handIn: ['post'] }).kind, 'reply')
  // A file only and a quiz are never the writing path, whatever the words say
  assert.equal(detectOpenWritingTask({ title: 'Week 5 Discussion', handIn: ['file'] }).isWriting, false)
  assert.equal(detectOpenWritingTask({ title: 'Reflection Journal 3', handIn: ['quiz'] }).isWriting, false)
  // Text or file: writing (the deliverable check runs first and keeps a file the words call for)
  assert.equal(detectOpenWritingTask({ title: silent, handIn: ['text', 'file'] }).isWriting, true)
  // An outside tool or nothing on the portal: the word rules, unchanged
  assert.deepEqual(detectOpenWritingTask({ title: 'Week 5 Discussion', handIn: ['tool'] }), detectOpenWritingTask({ title: 'Week 5 Discussion' }))
  assert.deepEqual(detectOpenWritingTask({ title: 'Chapter 4 Quiz', handIn: ['none'] }), detectOpenWritingTask({ title: 'Chapter 4 Quiz' }))
}

function snap(documentText: string, title = 'Assignment'): DomPageSnapshot {
  return {
    target: { appName: 't', engine: 'chromium', windowId: '1', tabId: '1', url: '', title: '' },
    url: 'https://lms.example.edu/a/1',
    title,
    documentText,
    fields: [{ id: 'af_1', kind: 'textarea', label: 'Comments' }],
    figures: [],
    totalControlsOnPage: 1,
    alreadyAnsweredCount: 0
  } as DomPageSnapshot
}

function deliverableDecision(): void {
  const page = snap('Write 500–700 words on this week’s reading. Comments: [[TEXTAREA id="af_1"]]')
  // No course data: today's words (nothing here says file)
  const bare = detectDeliverablePage(page, { titleHint: 'Week 3 response' })
  assert.equal(bare.isDeliverablePage, false)
  // A file only: a file to prepare, a paper by default; slides when the portal takes only slides
  const file = detectDeliverablePage(page, { titleHint: 'Week 3 response', handIn: ['file'] })
  assert.equal(file.isDeliverablePage, true)
  assert.equal(file.kind, 'paper')
  assert.match(file.reason, /course data/)
  assert.equal(detectDeliverablePage(page, { titleHint: 'Week 3 response', handIn: ['file'], handInFileTypes: ['pptx'] }).kind, 'presentation')
  assert.equal(detectDeliverablePage(page, { titleHint: 'Week 3 response', handIn: ['file'], handInFileTypes: ['mp4'] }).kind, 'video-script')
  // Typed text or a quiz: never a file, even when the words name a paper
  const paperWords = { ...snap('Research paper: write a 5 page paper. Accepted file types: .docx', 'Research paper'), fields: [], totalControlsOnPage: 0 } as DomPageSnapshot
  const byWords = detectDeliverablePage(paperWords, { titleHint: 'Research paper' })
  assert.equal(byWords.isDeliverablePage, true, `the words alone call it a file (${byWords.reason})`)
  assert.equal(detectDeliverablePage(paperWords, { titleHint: 'Research paper', handIn: ['text'] }).isDeliverablePage, false)
  assert.equal(detectDeliverablePage(paperWords, { titleHint: 'Research paper', handIn: ['quiz'] }).isDeliverablePage, false)
  // Text or file: today's choice between the two, whichever it is
  assert.deepEqual(detectDeliverablePage(paperWords, { titleHint: 'Research paper', handIn: ['text', 'file'] }), byWords)
  assert.deepEqual(detectDeliverablePage(page, { titleHint: 'Week 3 response', handIn: ['text', 'file'] }), bare)
  // The proctored gate still runs first
  const exam = snap('Proctored exam. Respondus LockDown Browser required.', 'Midterm exam')
  assert.equal(detectDeliverablePage(exam, { titleHint: 'Midterm exam', handIn: ['file'] }).isProctoredExam, true)
}

function laneDecision(): void {
  const base = { title: 'Week 3 — Module 2', itemType: 'Assignment' }
  assert.equal(classifyWorkLaneFromMetadata({ ...base, handIn: ['text'] }).workLane, 'fillable')
  assert.equal(classifyWorkLaneFromMetadata({ ...base, handIn: ['post'] }).workLane, 'fillable')
  assert.equal(classifyWorkLaneFromMetadata({ ...base, handIn: ['file'] }).workLane, 'copilot-prep')
  assert.match(classifyWorkLaneFromMetadata({ ...base, handIn: ['file'], handInFileTypes: ['pptx'] }).appPartHint, /slides/)
  assert.equal(classifyWorkLaneFromMetadata({ ...base, handIn: ['quiz'] }).workLane, 'fillable')
  const paper = { title: 'Research paper', itemType: 'Assignment' }
  assert.equal(classifyWorkLaneFromMetadata({ ...paper, handIn: ['text'] }).workLane, 'fillable', 'typed on the portal, whatever the title says')
  assert.deepEqual(classifyWorkLaneFromMetadata({ ...paper, handIn: ['text', 'file'] }), classifyWorkLaneFromMetadata(paper), 'text or file keeps the words’ choice')
  assert.deepEqual(classifyWorkLaneFromMetadata({ ...paper, handIn: ['tool'] }), classifyWorkLaneFromMetadata(paper), 'no route: the words, unchanged')
}

function statedFileTypes(): void {
  assert.equal(withHandInFileTypes(undefined, undefined), undefined, 'nothing stated stays nothing stated')
  assert.equal(withHandInFileTypes(undefined, ['docx', 'pdf']), undefined, 'the portal takes a file the app builds')
  assert.deepEqual(withHandInFileTypes(undefined, ['pdf']), { fileType: 'pdf' }, 'only a PDF: the file check makes it a convert step')
  assert.deepEqual(withHandInFileTypes({ fileType: 'docx' }, ['pdf']), { fileType: 'docx' }, 'the instructions’ own type wins')
  assert.deepEqual(withHandInFileTypes({ pages: { min: 3, max: 4 } } as never, ['pdf']), { pages: { min: 3, max: 4 }, fileType: 'pdf' })
  assert.equal(withHandInFileTypes(undefined, ['zz9']), undefined, 'an unknown type states nothing')
}

function chipKind(): void {
  const item = (over: Partial<PortalMissionItem>): PortalMissionItem =>
    ({ id: 'x', title: 'Week 3', course: 'C', importance: 'medium', bucket: 'task', itemType: '', dueLabel: '', summary: '', url: '', selected: true, completionMode: 'fill-and-review', status: 'pending', filledCount: 0, totalFields: 0, ...over }) as PortalMissionItem
  assert.equal(workKindOf(item({ courseDataId: 'assignment:1', handIn: ['text'] })), 'written')
  assert.equal(workKindOf(item({ courseDataId: 'assignment:1', handIn: ['post'] })), 'discussion')
  assert.equal(workKindOf(item({ courseDataId: 'assignment:1', handIn: ['quiz'] })), 'quiz')
  assert.equal(workKindOf(item({ courseDataId: 'assignment:1', handIn: ['text', 'file'] })), 'file')
}

/** The scorecard's task type: a quiz by course data is a quiz, whatever the page showed or the run prepared. */
function scorecardType(): void {
  const base = { isDeliverable: false, todoList: false }
  assert.deepEqual(deriveTaskTypes({ ...base, handIn: ['quiz'], handInRoute: 'quiz' }), ['auto-graded'], 'a start page with nothing to fill')
  assert.deepEqual(deriveTaskTypes({ ...base, isDeliverable: true, deliverableKind: 'paper', handIn: ['quiz'], handInRoute: 'quiz' }), ['auto-graded'], 'prepared answers are no paper')
  assert.deepEqual(deriveTaskTypes({ ...base, isDeliverable: true, deliverableKind: 'paper' }), ['file-deliverable'], 'no course data: as before')
  assert.deepEqual(deriveTaskTypes({ ...base, proctored: true, handIn: ['quiz'], handInRoute: 'quiz' }), ['proctored-exam'], 'a proctored exam stays one')
}

export const suite: TestSuite = {
  name: 'How work is handed in (course data → writing path, file, quiz, or the word rules)',
  run: async () => {
    routeCases()
    scorecardType()
    writingDecision()
    deliverableDecision()
    laneDecision()
    statedFileTypes()
    chipKind()
    console.log('  ✓ hand-in: route, open-writing decision with and without it, deliverable decision, lane, allowed file types → stated type, row kind')
  }
}
