/**
 * Open writing in text boxes + the universal persist gate + non-answer controls (roadmap M4).
 * Synthetic, generic fixtures only (no LMS's markup); zero network/API calls.
 */
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BrowserWindow } from 'electron'
import { buildExtractorScript } from '../../electron/services/autofill/browser/dom-extractor'
import { buildSingleFieldAsyncScript } from '../../electron/services/autofill/browser/dom-writer'
import type { DomFieldDescriptor, DomPageSnapshot } from '../../electron/services/autofill/browser/types'
import { detectDeliverablePage } from '../../electron/services/autofill/portal/deliver/deliverable-engine'
import {
  analyzeNonAnswerControls,
  classifyNonAnswerField,
  removeFieldMarker,
  stripNonAnswerControls
} from '../../electron/services/autofill/portal/safety/non-answer-controls'
import {
  DRAFT_BODY_ID,
  DRAFT_SUBJECT_ID,
  buildDraftOnlySnapshot,
  buildWritingSolverContext,
  detectOpenWritingTask,
  findRevealControl,
  findWritingEditor,
  openedWritingBox,
  restrictToWritingFields,
  revealWritingEditor,
  saveWritingDraft,
  withoutLeftAloneBoxes,
  writingFilledNote,
  heldWritingBody,
  writingBehindDialogNote,
  writingBodyHeldNote,
  writingNoEditorNote,
  writingPageReady
} from '../../electron/services/autofill/portal/writing/open-writing'
import { buildClickNavElementScript, buildUniversalActionMapScript } from '../../electron/services/autofill/portal/mission/page-scripts'
import { agentRunMode, classifyControl, gateControlClick, WRITING_CHOOSER_STAGE, type ControlEffect } from '../../electron/services/autofill/portal/safety/persist-gate'
import { stripSelfTrackingControls } from '../../electron/services/autofill/portal/safety/self-tracking'
import type { UniversalActionMap } from '../../electron/services/autofill/portal/types'
import { startMockPortalServer } from '../mock-portal-server'
import type { TestSuite } from './suites'
import { evidenceFromTaskRun, scoreStages } from '../../electron/services/autofill/quality/scorecard'

const INSTANT = { speed: 'instant' as const, showGlow: false, scrollToField: false, accent: 'blue' as const }

function persistGateTable(): void {
  const rows: Array<[string, Partial<Parameters<typeof classifyControl>[0]>, ControlEffect, boolean?]> = [
    // persist: saves, posts, uses an attempt, or changes the account
    ['Submit', { role: 'button' }, 'persist'],
    ['Post', { role: 'button' }, 'persist'],
    ['Post Reply', { role: 'button' }, 'persist'],
    ['Submit Reply', { role: 'button' }, 'persist'],
    ['Publish', { role: 'button' }, 'persist'],
    ['Send', { role: 'button' }, 'persist'],
    ['Save', { role: 'button' }, 'persist'],
    ['Save draft', { role: 'button' }, 'persist'],
    ['Save & Close', { role: 'button' }, 'persist'],
    ['Update', { role: 'button' }, 'persist'],
    ['Turn In', { role: 'button' }, 'persist'],
    ['Mark as Complete', { role: 'button' }, 'persist'],
    ['Delete', { role: 'button' }, 'persist'],
    ['Upload', { role: 'button' }, 'persist'],
    ['Add a File', { role: 'button' }, 'persist'],
    ['Enroll', { role: 'button' }, 'persist'],
    ['Start Quiz', { role: 'button' }, 'persist'],
    ['Begin Attempt', { role: 'button' }, 'persist'],
    ['Take the Exam', { role: 'link', href: 'https://lms.example.edu/q/1' }, 'persist'],
    ['Subscribe', { role: 'button' }, 'persist'],
    ['Subscribed', { role: 'button' }, 'persist'],
    ['Check Answer', { role: 'button' }, 'persist'],
    ['Log out', { role: 'link', href: 'https://lms.example.edu/home' }, 'persist'],
    ['Account', { role: 'link', href: 'https://lms.example.edu/logout' }, 'persist'],
    ['Proceed', { role: 'button', type: 'submit' }, 'persist'],
    ['Reply', { role: 'button', type: 'submit' }, 'persist'],
    // reveal: opens an editor / expands, saves nothing
    ['Start a New Thread', { role: 'button' }, 'reveal', true],
    ['New Post', { role: 'button' }, 'reveal', true],
    ['Compose', { role: 'button' }, 'reveal', true],
    ['Reply', { role: 'link' }, 'reveal', true],
    ['Reply to Thread', { role: 'button' }, 'reveal', true],
    ['Write a reply', { role: 'button' }, 'reveal', true],
    ['Add Entry', { role: 'button' }, 'reveal', true],
    ['Create Thread', { role: 'button' }, 'reveal', true],
    ['Add a new discussion topic', { role: 'link', href: 'https://lms.example.edu/forum/new' }, 'reveal', true],
    ['New Journal Entry', { role: 'button' }, 'reveal', true],
    ['Show more', { role: 'button' }, 'reveal', false],
    ['Expand all', { role: 'button' }, 'reveal', false],
    ['Show Description', { role: 'link' }, 'reveal', false],
    // navigate
    ['Next', { role: 'button' }, 'navigate'],
    ['Previous', { role: 'button' }, 'navigate'],
    ['Back to Discussions', { role: 'link' }, 'navigate'],
    ['Week 3 Reading', { role: 'link', href: 'https://lms.example.edu/c/3' }, 'navigate'],
    ['Submit your final project slides here before Friday', { role: 'link', href: 'https://lms.example.edu/a/9' }, 'navigate'],
    ['Grades', { role: 'tab' }, 'navigate'],
    ['Resume Quiz', { role: 'button' }, 'navigate'],
    ['Open Activity', { role: 'button' }, 'navigate'],
    ['Launch External Tool', { role: 'button' }, 'navigate'],
    ['Load in a new window', { role: 'button' }, 'navigate'],
    // unknown (allowed, no evidence either way)
    ['Begin', { role: 'button' }, 'unknown'],
    ['Start Assignment', { role: 'button' }, 'unknown']
  ]
  assert.ok(rows.length >= 20)
  for (const [label, extra, effect, opensEditor] of rows) {
    const c = classifyControl({ label, ...extra })
    assert.equal(c.effect, effect, `"${label}" (${JSON.stringify(extra)}) should be ${effect}, got ${c.effect} — ${c.reason}`)
    if (opensEditor !== undefined) assert.equal(c.opensEditor, opensEditor, `"${label}" opensEditor`)
  }
  // The gate: Review first never clicks a persisting control; submit modes keep current behaviour.
  assert.equal(gateControlClick({ label: 'Post' }, 'fill-and-review').allowed, false)
  assert.equal(gateControlClick({ label: 'Start Quiz' }, 'fill-and-review').allowed, false)
  // Canvas's typed-text hand-in hides its box behind "Start Assignment" (found in the first-week rehearsal,
  // where Review first left the problem set undone): the model's pick of the control that opens the
  // editor may press a control the rules cannot place, once, before anything is typed. Nothing that
  // persists, starts an attempt or posts answers gets that exception, and no other stage does.
  const startAssignment = { label: 'Start Assignment', role: 'button' }
  assert.equal(gateControlClick(startAssignment, 'fill-and-review', { stage: 'before-solve' }).allowed, false)
  assert.equal(gateControlClick(startAssignment, 'fill-and-review', { stage: WRITING_CHOOSER_STAGE }).allowed, true)
  for (const unsafe of [{ label: 'Submit Assignment', role: 'button' }, { label: 'Take the Quiz', role: 'button' }, { label: 'Start Assignment', role: 'button', postsAnswers: true }]) {
    assert.equal(gateControlClick(unsafe, 'fill-and-review', { stage: WRITING_CHOOSER_STAGE }).allowed, false, unsafe.label)
  }
  // A run an agent starts through the dev harness is Review first: by default, and whatever it asks
  // for, until the owner starts the app with the submit switch (hard limit 1).
  assert.deepEqual(agentRunMode(undefined, false), { mode: 'fill-and-review', downgraded: false })
  assert.deepEqual(agentRunMode('fill-and-submit', false), { mode: 'fill-and-review', downgraded: true })
  assert.deepEqual(agentRunMode('submit-steps', false), { mode: 'fill-and-review', downgraded: true })
  assert.deepEqual(agentRunMode('bogus' as never, true), { mode: 'fill-and-review', downgraded: false })
  assert.deepEqual(agentRunMode('fill-and-submit', true), { mode: 'fill-and-submit', downgraded: false })
  // Prepare only submits nothing: never downgraded, never upgraded (execution-policy.test.ts has the rest)
  assert.deepEqual(agentRunMode('prepare-only', false), { mode: 'prepare-only', downgraded: false })
  assert.deepEqual(agentRunMode('prepare-only', true), { mode: 'prepare-only', downgraded: false })
  assert.equal(gateControlClick({ label: 'Save draft' }, 'fill-and-review').allowed, false)
  assert.equal(gateControlClick({ label: 'Post' }, 'fill-and-submit').allowed, true)
  assert.equal(gateControlClick({ label: 'Start a New Thread' }, 'fill-and-review').allowed, true)
  assert.equal(gateControlClick({ label: 'Next Question' }, 'fill-and-review').allowed, true)
  assert.match(gateControlClick({ label: 'Start Quiz' }, 'fill-and-review').reason, /Review first/)
}

function nonAnswerUnits(): void {
  const f = (over: Partial<DomFieldDescriptor>): DomFieldDescriptor => ({ id: 'x', kind: 'text', label: '', ...over })
  const drop: Array<[DomFieldDescriptor, string]> = [
    [f({ label: 'topic', placeholder: 'Search Week 4 discussion', signals: { inputType: 'search' } }), 'search'],
    [f({ label: 'Keywords', signals: { inSearch: true } }), 'search'],
    [f({ label: 'Search posts' }), 'search'],
    [f({ label: 'Find', placeholder: 'Filter threads…' }), 'search'],
    [f({ label: 'Page Number' }), 'pagination'],
    [f({ label: 'Go to page' }), 'pagination'],
    [f({ kind: 'select', label: 'Results per page', options: [{ id: '10', label: '10' }, { id: '25', label: '25' }] }), 'pagination'],
    [f({ label: 'Current', signals: { region: 'Pagination' } }), 'pagination'],
    [f({ kind: 'select', label: 'Sort by', options: [{ id: 'n', label: 'Newest first' }, { id: 'o', label: 'Oldest first' }, { id: 'r', label: 'Most replies' }] }), 'sort-or-view'],
    [f({ kind: 'select', label: 'Show', options: [{ id: 'a', label: 'All threads' }, { id: 'u', label: 'Unread' }, { id: 'f', label: 'Flagged' }] }), 'sort-or-view'],
    [f({ label: 'ignore' }), 'internal'],
    [f({ label: 'Leave this field blank' }), 'internal'],
    [f({ label: 'Text input', signals: { visuallyHidden: true } }), 'hidden'],
    [f({ label: 'Username' }), 'sign-in'],
    [f({ label: 'Email', signals: { inLoginForm: true, inputType: 'email' } }), 'sign-in'],
    [f({ label: 'Code', signals: { autocomplete: 'one-time-code' } }), 'sign-in']
  ]
  for (const [field, reason] of drop) {
    assert.equal(classifyNonAnswerField(field), reason, `"${field.label}" should be dropped as ${reason}`)
  }
  const keep: DomFieldDescriptor[] = [
    f({ label: 'Subject' }),
    f({ label: 'Your answer' }),
    f({ kind: 'textarea', label: 'Message body' }),
    f({ kind: 'contenteditable', label: 'Rich text answer' }),
    f({ label: 'Find the value of x', placeholder: 'Enter a number' }),
    f({ kind: 'select', label: 'Order of events (first)', options: [{ id: '1', label: 'Treaty signed' }, { id: '2', label: 'War declared' }] }),
    f({ kind: 'select', label: 'Which of the following is a price ceiling?', options: [{ id: 'a', label: 'Rent control' }, { id: 'b', label: 'Minimum wage' }] }),
    f({ kind: 'select', label: 'Dropdown', options: [{ id: 'a', label: 'Elastic' }, { id: 'b', label: 'Inelastic' }], signals: { visuallyHidden: true } }),
    f({ kind: 'checkbox', label: 'Option B', signals: { visuallyHidden: true } }),
    f({ kind: 'radio-group', label: 'Multiple choice', options: [{ id: 'a', label: 'True' }, { id: 'b', label: 'False' }] }),
    f({ label: 'Email address', signals: { inputType: 'email' } }),
    f({ label: 'Page 3 answer: total revenue' })
  ]
  for (const field of keep) assert.equal(classifyNonAnswerField(field), null, `"${field.label}" is an answer slot`)

  // Markers of dropped controls leave the text; everything else stays.
  const text = 'Q1 [[INPUT id="af_1" type="search" placeholder="Search"]] Q2 [[SELECT id="af_2" options=["Newest" | "Oldest"]]] Q3 [[TEXTAREA id="af_3"]]'
  const once = removeFieldMarker(removeFieldMarker(text, 'af_1'), 'af_2')
  assert.ok(!once.includes('af_1') && !once.includes('af_2') && once.includes('[[TEXTAREA id="af_3"]]'), once)
}

function writingDetectionUnits(): void {
  const yes = [
    'Answer the question of the week in a discussion post',
    'Week 5 Discussion: Price elasticity',
    'Introduce Yourself',
    'Reflection Journal 3',
    'Reply to two classmates',
    'Short answer: define opportunity cost'
  ]
  for (const t of yes) assert.ok(detectOpenWritingTask({ title: t }).isWriting, `"${t}" is open writing`)
  const no = ['Chapter 4 Quiz', 'Final Project Presentation', 'Homework 6 (WebAssign)', 'Research paper upload', 'Post-test']
  for (const t of no) assert.ok(!detectOpenWritingTask({ title: t }).isWriting, `"${t}" is not open writing`)
  assert.ok(
    detectOpenWritingTask({ title: 'Week 9 question', pageText: 'Topic description … Start a New Thread … 3 threads' }).isWriting,
    'page vocabulary marks a writing space'
  )
  // After the post is filled, the form's leftover "Post anonymously" box is still never a target.
  const leftover: DomFieldDescriptor[] = [{ id: 'c1', kind: 'checkbox', label: 'Post anonymously' }]
  assert.deepEqual(restrictToWritingFields(detectOpenWritingTask({ title: 'Week 5 Discussion' }), leftover), [])
  const mixed: DomFieldDescriptor[] = [{ id: 'r1', kind: 'radio-group', label: 'Q1', options: [{ id: 'a', label: 'A' }] }]
  assert.equal(restrictToWritingFields(detectOpenWritingTask({ title: 'Short answer set 2' }), mixed).length, 1)
  // A discussion task is not a "video deliverable" because the course menu links a video tool.
  const snap = {
    target: { appName: 't', engine: 'chromium', windowId: '1', tabId: '1', url: '', title: '' },
    url: 'https://lms.example.edu/d/1',
    title: 'Week 16 discussion',
    documentText: 'Course menu: Content Grades Video Assignment Classlist. What was your biggest takeaway this term?',
    fields: [],
    figures: [],
    totalControlsOnPage: 0,
    alreadyAnsweredCount: 0
  } as DomPageSnapshot
  assert.equal(detectDeliverablePage(snap, { titleHint: 'Answer the question of the week in a discussion post' }).isDeliverablePage, false)
  assert.equal(detectDeliverablePage(snap, { titleHint: 'Record a video discussion post' }).isDeliverablePage, true, 'a recording named by the item still wins')
  const ctx = buildWritingSolverContext(detectOpenWritingTask({ title: 'Week 5 Discussion' }), 'Prompt: explain X [[INPUT id="af_1" type="search"]]')
  assert.match(ctx, /discussion post/)
  assert.ok(!ctx.includes('[[INPUT'), 'field markers never reach the writing prompt')
  assert.match(writingNoEditorNote(detectOpenWritingTask({ title: 'Discussion' }), 'x', true), /couldn't find where to write the discussion post.*paste the draft/i)
  // The place to write sits behind a dialog the page opened: the student is told to answer it; the app never does
  const behind = writingBehindDialogNote(detectOpenWritingTask({ title: 'Discussion' }), 'Restore draft?', true)
  assert.match(behind, /asking a question \(“Restore draft\?”\) before it shows where to write the discussion post/)
  assert.match(behind, /Answer it in the tab.*paste the draft.*Nothing was posted/)
  assert.doesNotMatch(writingBehindDialogNote(detectOpenWritingTask({ title: 'Discussion' }), '', false), /“|paste/)

  // A place to write that already holds unsent text (live on the local Canvas, 2026-12-12: a second
  // run reused the tab that held the first run's text and said it "couldn't find where to write").
  // The body is chosen among all multi-line boxes, filled or not; a held body is never overwritten
  // and no smaller box beside it takes the piece.
  {
    const piece = detectOpenWritingTask({ title: 'Week 1 Response', handIn: ['text'] })
    assert.ok(piece.isWriting && piece.kind !== 'short-answer')
    const box = (id: string, kind: 'textarea' | 'contenteditable', label: string, signals: Record<string, unknown>) =>
      ({ id, kind, label, required: false, signals }) as unknown as DomFieldDescriptor
    const editorHeld = { kind: 'contenteditable' as const, label: 'Rich Text Area', signals: { richText: true, area: 90000 } }
    const comments = box('c1', 'textarea', 'Comments...', { area: 6000 })
    // The editor holds text, the comments box is empty: the comments box is not the place to write
    assert.deepEqual(heldWritingBody(piece, [comments], [editorHeld]), { held: true, rich: true })
    assert.deepEqual(restrictToWritingFields(piece, [comments], { answered: [editorHeld] }), [])
    assert.deepEqual(restrictToWritingFields(piece, [comments]).map((f) => f.id), ['c1'], 'unchanged when the caller knows of no filled box')
    // Both hold text (nothing to fill at all)
    assert.equal(heldWritingBody(piece, [], [editorHeld, { kind: 'textarea', label: 'Comments...', signals: { area: 6000 } }]).held, true)
    // The comments box holds text, the editor is open and empty: the editor is still the body
    const editorOpen = box('e1', 'contenteditable', 'Rich Text Area', { richText: true, area: 90000 })
    assert.deepEqual(heldWritingBody(piece, [editorOpen], [{ kind: 'textarea', label: 'Comments...', signals: { area: 6000 } }]), { held: false, rich: false })
    assert.deepEqual(restrictToWritingFields(piece, [editorOpen], { answered: [{ kind: 'textarea', label: 'Comments...', signals: { area: 6000 } }] }).map((f) => f.id), ['e1'])
    // A plain box that holds text and nothing else: held, but not known to be an open editor
    assert.deepEqual(heldWritingBody(piece, [], [{ kind: 'textarea', label: 'Antwort', signals: { area: 40000 } }]), { held: true, rich: false })
    // Filled controls that are no place to write (a search box, a hidden mirror of the editor) hold nothing
    assert.equal(heldWritingBody(piece, [editorOpen], [{ kind: 'text', label: 'Search', signals: {} }]).held, false)
    assert.equal(heldWritingBody(piece, [], [{ kind: 'textarea', label: 'mirror', signals: { visuallyHidden: true } }]).held, false)
    // Not a one-piece task: the rule says nothing
    assert.equal(heldWritingBody(detectOpenWritingTask({ title: 'Quiz 3' }), [], [editorHeld]).held, false)
    const heldNote = writingBodyHeldNote(piece, true)
    assert.match(heldNote, /already holds text that was not sent, so it was left as it is\. The new draft is in a file.*Nothing was posted/)
    assert.doesNotMatch(writingBodyHeldNote(piece, false), /draft/)
  }
  assert.match(writingFilledNote(detectOpenWritingTask({ title: 'Discussion' }), 2, true), /nothing was posted/)
}

/** A one-piece writing page: the body is chosen by structure, and only the subject and the body are written. */
function onePieceUnits(): void {
  const response = detectOpenWritingTask({ title: 'Week 4', handIn: ['text'] })
  const comments: DomFieldDescriptor = { id: 'c', kind: 'textarea', label: 'أضف تعليقًا', placeholder: 'أضف تعليقًا', signals: { area: 600 * 40 } }
  const editor: DomFieldDescriptor = { id: 'e', kind: 'contenteditable', label: 'نص الإجابة', signals: { richText: true, area: 700 * 300 } }
  const subject: DomFieldDescriptor = { id: 's', kind: 'text', label: 'Subject' }
  const anon: DomFieldDescriptor = { id: 'k', kind: 'checkbox', label: 'نشر دون اسم' }
  // The one rich-text editor is the body, whatever comes first and whatever the labels say
  assert.equal(findWritingEditor([comments, editor])?.bodyId, 'e')
  assert.deepEqual(findWritingEditor([comments, editor])?.fieldIds, ['e'], 'the comments box is not part of the piece')
  assert.equal(findWritingEditor([{ ...comments, signals: { area: 900 * 900 } }, editor])?.bodyId, 'e', 'one rich editor wins over a bigger plain box')
  // No rich editor: the largest shown box; several rich editors: the largest of them
  const big: DomFieldDescriptor = { id: 'b', kind: 'textarea', label: 'Comments', signals: { area: 700 * 300 } }
  assert.equal(findWritingEditor([comments, big])?.bodyId, 'b', 'the largest box, not the one whose label says "comment"')
  assert.equal(findWritingEditor([{ ...editor, id: 'e1', signals: { richText: true, area: 100 } }, editor])?.bodyId, 'e')
  // Same size: the label breaks the tie; no sizes known (older pages): label, then the first
  const same = (id: string, label: string): DomFieldDescriptor => ({ id, kind: 'textarea', label, signals: { area: 5000 } })
  assert.equal(findWritingEditor([same('x', 'Notes'), same('y', 'Your response')])?.bodyId, 'y')
  assert.equal(findWritingEditor([same('x', 'ملاحظات'), same('y', 'ملاحظات')])?.bodyId, 'x')
  assert.equal(findWritingEditor([{ id: 'p', kind: 'textarea', label: 'Notes' }, { id: 'q', kind: 'textarea', label: 'Message' }])?.bodyId, 'q')
  assert.equal(findWritingEditor([{ ...big, signals: { area: 9e5, visuallyHidden: true } }, comments])?.bodyId, 'c', 'a hidden box is never the body')
  // Only the subject and the body are offered; every other box stays as it is
  assert.deepEqual(restrictToWritingFields(response, [comments, subject, editor, anon]).map((f) => f.id), ['s', 'e'])
  assert.deepEqual(restrictToWritingFields(response, [comments, editor], { bodyWritten: true }), [], 'once the body is in, nothing more is written')
  assert.deepEqual(restrictToWritingFields(response, [comments], { bodyWritten: true }), [], 'the box left alone is never taken for the body later')
  // A short-answer set keeps its own rule: every text box, and choice questions when no editor
  const short = detectOpenWritingTask({ title: 'Short answer set 2' })
  assert.equal(short.kind, 'short-answer')
  // Ready to write = the editor is on the page. A board's search box (labelled in any language), a
  // sort list and a page number are no place to write: the editor still has to be opened.
  const post = detectOpenWritingTask({ title: 'Week 1', handIn: ['post'] })
  const search: DomFieldDescriptor = { id: 'q', kind: 'text', label: 'البحث في الإدخالات أو المؤلف', placeholder: 'البحث...' }
  const sort: DomFieldDescriptor = { id: 'o', kind: 'select', label: 'فرز حسب' }
  assert.equal(writingPageReady(post, [search]), false, 'a search box alone: the editor is still closed')
  assert.equal(writingPageReady(post, [search, sort, anon]), false)
  assert.equal(writingPageReady(post, [search, editor]), true)
  assert.equal(writingPageReady(post, []), false)
  assert.equal(writingPageReady(short, [search]), null, 'a set of questions keeps the caller\'s own rule')
  assert.equal(writingPageReady(detectOpenWritingTask({ title: 'Week 2 Quiz', handIn: ['quiz'] }), [search]), null, 'not a writing task')
  assert.deepEqual(restrictToWritingFields(short, [comments, editor, anon]).map((f) => f.id), ['c', 'e'])
  // The writer never sees the box left alone
  const snap = {
    target: { appName: 't', engine: 'chromium', windowId: '1', tabId: '1', url: '', title: '' },
    url: 'https://lms.example.edu/a/1',
    title: 'Week 4',
    documentText: 'Write 300 words. [[TEXTAREA id="c" placeholder="أضف تعليقًا"]] Answer: [[TEXTAREA id="e"]]',
    fields: [comments, editor],
    figures: [],
    totalControlsOnPage: 2,
    alreadyAnsweredCount: 0
  } as DomPageSnapshot
  const seen = withoutLeftAloneBoxes(snap, response, [editor])
  assert.ok(!seen.documentText.includes('id="c"') && seen.documentText.includes('id="e"'), seen.documentText)
  assert.equal(withoutLeftAloneBoxes(snap, short, [editor]), snap, 'a short-answer set sees every box')
  assert.equal(withoutLeftAloneBoxes(snap, response, [comments, editor]), snap)
}

// A typed-text entry page, labels in Arabic: a placeholder-only comments box before the open
// rich-text editor (generic markup invented for this test)
const ONE_PIECE_HTML = `<!doctype html><html lang="ar" dir="rtl"><head><title>الأسبوع 4</title></head><body>
<main>
  <h1>الأسبوع 4: الرد</h1>
  <p>Write 300 to 400 words on the reading.</p>
  <form id="f" onsubmit="event.preventDefault();window.__persisted='submit'">
    <textarea id="cmt" rows="2" cols="40" placeholder="أضف تعليقًا"></textarea>
    <div><span id="lbl">نص الإجابة</span>
      <div id="ed" contenteditable="true" role="textbox" aria-multiline="true" aria-labelledby="lbl" style="min-height:260px;width:640px;border:1px solid #888"></div>
    </div>
    <button type="submit">إرسال الواجب</button>
  </form>
</main><script>window.__persisted=''</script></body></html>`

async function onePiecePageFlow(win: BrowserWindow): Promise<void> {
  await load(win, ONE_PIECE_HTML)
  const snap = await snapshotOf(win)
  const cmt = snap.fields.find((f) => f.kind === 'textarea')
  const ed = snap.fields.find((f) => f.kind === 'contenteditable')
  assert.ok(cmt && ed, `both boxes read: ${snap.fields.map((f) => `${f.kind}:${f.label}`).join(', ')}`)
  assert.equal(ed!.signals?.richText, true, 'the editable region is a rich-text editor')
  assert.ok(!cmt!.signals?.richText)
  assert.ok((ed!.signals?.area ?? 0) > (cmt!.signals?.area ?? 0), `sizes read: editor ${ed!.signals?.area}, box ${cmt!.signals?.area}`)
  const task = detectOpenWritingTask({ title: 'الأسبوع 4', handIn: ['text'] })
  const editor = findWritingEditor(snap.fields)
  assert.equal(editor?.bodyId, ed!.id, 'the editor is the body, not the box before it')
  assert.deepEqual(restrictToWritingFields(task, snap.fields).map((f) => f.id), [ed!.id])
  assert.ok(!withoutLeftAloneBoxes(snap, task, [ed!]).documentText.includes(`id="${cmt!.id}"`))
  const res = JSON.parse(
    await win.webContents.executeJavaScript(buildSingleFieldAsyncScript({ id: ed!.id, action: 'fill', value: 'First paragraph.\n\nSecond paragraph.' }, INSTANT))
  ) as { ok: boolean }
  assert.ok(res.ok)
  const state = JSON.parse(
    await win.webContents.executeJavaScript(`JSON.stringify({ cmt: document.getElementById('cmt').value, ed: document.getElementById('ed').innerText, p: window.__persisted })`)
  ) as { cmt: string; ed: string; p: string }
  assert.equal(state.cmt, '', 'the comments box stays empty')
  assert.match(state.ed, /First paragraph\.[\s\S]+Second paragraph\./)
  assert.equal(state.p, '', 'nothing sent')
}

// The place to write sits behind a control whose label no word rule knows (Arabic "Start the
// assignment"): the task chooser's click is judged by its outcome
const CHOOSER_OPENS_HTML = `<!doctype html><html lang="ar" dir="rtl"><head><title>الأسبوع 5</title></head><body>
<main>
  <h1>الأسبوع 5</h1>
  <p>Write 300 to 400 words on the reading.</p>
  <input type="search" aria-label="بحث">
  <button type="button" id="go" aria-expanded="false" aria-controls="f" onclick="document.getElementById('f').hidden=false">ابدأ الواجب</button>
  <button type="button" id="noop" onclick="window.__clicked='noop'">طباعة</button>
  <form id="f" hidden onsubmit="event.preventDefault();window.__persisted='submit'">
    <div><span id="lbl">نص الإجابة</span>
      <div id="ed" contenteditable="true" aria-labelledby="lbl" style="min-height:200px;width:600px"></div></div>
    <button type="submit">إرسال الواجب</button>
  </form>
</main><script>window.__persisted='';window.__clicked=''</script></body></html>`

async function chooserOpensEditorFlow(win: BrowserWindow): Promise<void> {
  // Pure outcome check: more shown multi-line boxes than before
  const box = (id: string, hidden = false): DomFieldDescriptor => ({ id, kind: 'textarea', label: 'x', signals: hidden ? { visuallyHidden: true } : {} })
  assert.equal(openedWritingBox([], [box('a')]), true)
  assert.equal(openedWritingBox([box('a')], [box('b')]), false, 'ids are given anew on every read: counted, not compared')
  assert.equal(openedWritingBox([], [box('a', true)]), false, 'a box that is not shown opens nothing')
  assert.equal(openedWritingBox(undefined, [{ id: 's', kind: 'text', label: 'x' }]), false, 'a one-line box is not a place to write a piece')

  await load(win, CHOOSER_OPENS_HTML)
  const before = await snapshotOf(win)
  const map = await opsFor(win).captureActionMap()
  assert.equal(findRevealControl(map!.elements), null, 'no word rule knows this control')
  const go = map!.elements.find((e) => e.label === 'ابدأ الواجب')!
  const noop = map!.elements.find((e) => e.label === 'طباعة')!
  // The page marks the first as showing a part of itself (aria-expanded): structure places it. The second
  // is a button no rule can place, which Review First leaves to the student (owner, 2026-12-19)
  assert.equal(gateControlClick(go, 'fill-and-review').allowed, true, `${go.label} passes the click gate`)
  assert.equal(gateControlClick(noop, 'fill-and-review').allowed, false, `${noop.label} cannot be placed: not clicked`)
  // A click that opens nothing: the draft path stays
  assert.ok(JSON.parse(await win.webContents.executeJavaScript(buildClickNavElementScript(noop.id))).ok)
  assert.equal(openedWritingBox(before.fields, (await snapshotOf(win)).fields), false)
  // The click that opens the place to write
  assert.ok(JSON.parse(await win.webContents.executeJavaScript(buildClickNavElementScript(go.id))).ok)
  const after = await snapshotOf(win)
  assert.equal(openedWritingBox(before.fields, after.fields), true)
  assert.equal(after.fields.find((f) => f.id === findWritingEditor(after.fields)?.bodyId)?.kind, 'contenteditable')
  assert.equal(await win.webContents.executeJavaScript('window.__persisted'), '', 'nothing sent')
}

// ── Synthetic forum page: generic markup invented for this test ─────────────────────────────────
const FORUM_HTML = `<!doctype html><html><head><title>Week 4: Which policy works best? - Forum</title>
<style>.vh{position:absolute;left:-10000px;width:1px;height:1px;overflow:hidden}</style></head><body>
<header><a href="https://lms.example.edu/home">Home</a> <a href="https://lms.example.edu/grades">Grades</a></header>
<main>
  <h1>Week 4: Which policy works best?</h1>
  <div class="topic-tools">
    <input type="search" aria-label="topic" placeholder="Search Week 4: Which policy works best?">
    <button type="button" id="subBtn" onclick="window.__persisted='subscribe'">Subscribe</button>
    <select aria-label="Sort by"><option value="">Choose…</option><option>Newest first</option><option>Oldest first</option><option>Most replies</option></select>
  </div>
  <input type="text" class="vh" aria-label="ignore"><input type="text" class="vh" aria-label="ignore">
  <input type="text" name="website" style="position:absolute;width:1px;height:1px;clip:rect(0 0 0 0);overflow:hidden">
  <section><h2>Prompt</h2><p>In 200–300 words, argue which policy from this week's reading best reduces congestion, and respond to one counter-argument.</p></section>
  <button type="button" id="startBtn" onclick="document.getElementById('composer').hidden=false">Start a New Thread</button>
  <form id="composer" hidden onsubmit="event.preventDefault();window.__persisted='post'">
    <label for="subj">Subject</label> <input id="subj" type="text">
    <div><span id="bodyLbl">Message</span> <forum-editor aria-labelledby="bodyLbl"></forum-editor></div>
    <label><input type="checkbox" id="anon"> Post anonymously</label>
    <button type="submit" id="postBtn">Post</button>
    <button type="button" onclick="window.__persisted='draft'">Save Draft</button>
    <button type="button" onclick="document.getElementById('composer').hidden=true">Cancel</button>
  </form>
  <article><h3>Thread: Tolls are fairer</h3><p>Some reply text.</p><a href="https://lms.example.edu/t/1">Read thread</a></article>
  <nav aria-label="Pagination"><a href="https://lms.example.edu/p/2">2</a></nav>
  <div aria-label="Pagination"><input type="text" aria-label="Page Number" value=""> of 3</div>
</main>
<script>
  window.__persisted = '';
  customElements.define('forum-editor', class extends HTMLElement {
    connectedCallback() {
      if (this.shadowRoot) return;
      const sr = this.attachShadow({ mode: 'open' });
      const f = document.createElement('iframe');
      f.setAttribute('title', 'Rich text editor');
      f.style.width = '600px'; f.style.height = '180px';
      sr.appendChild(f);
      const d = f.contentDocument;
      d.open(); d.write('<!doctype html><html><body contenteditable="true" aria-label="Rich text area"></body></html>'); d.close();
    }
  });
</script></body></html>`

async function load(win: BrowserWindow, html: string): Promise<void> {
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html))
}

async function snapshotOf(win: BrowserWindow): Promise<DomPageSnapshot> {
  const raw = JSON.parse(await win.webContents.executeJavaScript(buildExtractorScript())) as DomPageSnapshot
  return stripSelfTrackingControls(
    stripNonAnswerControls({
      ...raw,
      target: { appName: 'test', engine: 'chromium', windowId: '1', tabId: '1', url: raw.url, title: raw.title },
      fields: raw.fields || [],
      figures: raw.figures || [],
      stepSubmitGroups: raw.stepSubmitGroups || []
    })
  )
}

function opsFor(win: BrowserWindow): Parameters<typeof revealWritingEditor>[0] {
  return {
    captureActionMap: async () =>
      JSON.parse(await win.webContents.executeJavaScript(buildUniversalActionMapScript())) as UniversalActionMap,
    click: async (id) => JSON.parse(await win.webContents.executeJavaScript(buildClickNavElementScript(id))) as { ok: boolean },
    recapture: () => snapshotOf(win),
    wait: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 120)))
  }
}

async function forumPageFlow(win: BrowserWindow): Promise<void> {
  await load(win, FORUM_HTML)
  const before = await snapshotOf(win)
  assert.equal(before.fields.length, 0, `no answer fields before the reveal; got ${before.fields.map((f) => f.label).join(', ')}`)
  const reasons = new Set((before.nonAnswerControls || []).map((c) => c.reason))
  for (const r of ['search', 'sort-or-view', 'internal', 'pagination', 'hidden']) assert.ok(reasons.has(r), `dropped a ${r} control`)
  assert.ok(!/\[\[(INPUT|SELECT)/.test(before.documentText), 'non-answer markers left the page text')
  assert.match(before.documentText, /200–300 words/, 'the prompt text stays')

  const task = detectOpenWritingTask({ title: 'Answer the question of the week in a discussion post' })
  assert.ok(task.isWriting)

  // Click safety on the page as it stands: Subscribe persists; the reveal control is found.
  const map0 = await opsFor(win).captureActionMap()
  const sub = map0!.elements.find((e) => e.label === 'Subscribe')!
  assert.equal(classifyControl(sub).effect, 'persist')
  assert.equal(findRevealControl(map0!.elements)?.label, 'Start a New Thread')

  const rev = await revealWritingEditor(opsFor(win), { polls: 6, pollMs: 120 })
  assert.equal(rev.outcome, 'revealed', rev.reason)
  assert.equal(rev.control?.label, 'Start a New Thread')
  const after = rev.snapshot!
  const editor = rev.editor!
  const body = after.fields.find((f) => f.id === editor.bodyId)!
  assert.equal(body.kind, 'contenteditable', 'the rich editor inside a shadow root + iframe is found')
  assert.ok(editor.subjectId, 'subject box found')
  assert.equal(after.fields.find((f) => f.id === editor.subjectId)!.label, 'Subject')
  const targets = restrictToWritingFields(task, after.fields)
  assert.ok(!targets.some((f) => f.kind === 'checkbox'), '"Post anonymously" is never a writing target')
  assert.deepEqual(new Set(targets.map((f) => f.id)), new Set([editor.subjectId!, editor.bodyId]))

  // The composer's buttons: Post / Save Draft persist and are blocked in Review first.
  const map1 = await opsFor(win).captureActionMap()
  for (const label of ['Post', 'Save Draft']) {
    const el = map1!.elements.find((e) => e.label === label)
    assert.ok(el, `${label} visible after reveal`)
    assert.equal(gateControlClick(el!, 'fill-and-review').allowed, false, `${label} blocked in Review first`)
  }

  // Fill subject + body through the normal dom-writer path.
  const fill = async (id: string, value: string): Promise<{ ok: boolean }> =>
    JSON.parse(await win.webContents.executeJavaScript(buildSingleFieldAsyncScript({ id, action: 'fill', value }, INSTANT)))
  assert.ok((await fill(editor.subjectId!, 'Congestion pricing works best')).ok)
  assert.ok((await fill(editor.bodyId, 'Congestion pricing reduces peak traffic because…\n\nCritics say tolls are regressive, but…')).ok)
  const filled = JSON.parse(
    await win.webContents.executeJavaScript(`JSON.stringify({
      subj: document.getElementById('subj').value,
      body: document.querySelector('forum-editor').shadowRoot.querySelector('iframe').contentDocument.body.textContent,
      paras: document.querySelector('forum-editor').shadowRoot.querySelector('iframe').contentDocument.body.querySelectorAll('p').length,
      persisted: window.__persisted,
      anon: document.getElementById('anon').checked
    })`)
  ) as { subj: string; body: string; paras: number; persisted: string; anon: boolean }
  assert.equal(filled.subj, 'Congestion pricing works best')
  assert.match(filled.body, /Congestion pricing reduces peak traffic/)
  assert.equal(filled.paras, 2, 'paragraphs survive in the rich editor')
  assert.equal(filled.persisted, '', 'nothing was posted, saved or subscribed')
  assert.equal(filled.anon, false)

  // No editor reachable → the draft is still produced from the page and saved for pasting.
  const draftSnap = buildDraftOnlySnapshot(before, task)
  assert.deepEqual(draftSnap.fields.map((f) => f.id), [DRAFT_SUBJECT_ID, DRAFT_BODY_ID])
  assert.match(draftSnap.documentText, /200–300 words[\s\S]*\[\[TEXTAREA id="af_draft_body"\]\]/)
  const dir = mkdtempSync(join(tmpdir(), 'writing-draft-'))
  try {
    const saved = saveWritingDraft({ course: 'ECON 101', title: 'Week 4 discussion', subject: 'Tolls', body: 'Draft body.', task, baseDir: dir })
    assert.equal(saved.files.length, 1)
    assert.ok(existsSync(saved.files[0].path))
    assert.match(readFileSync(saved.files[0].path, 'utf8'), /^Subject: Tolls\n\nDraft body\.\n$/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

async function editorMissingFlow(win: BrowserWindow): Promise<void> {
  // A reveal control that opens nothing: honest "editor-not-found", never a fake fill.
  await load(
    win,
    `<!doctype html><html><body><main><p>Discuss the reading.</p><input type="search" placeholder="Search">
     <button type="button">Reply to Thread</button></main></body></html>`
  )
  const rev = await revealWritingEditor(opsFor(win), { polls: 2, pollMs: 50 })
  assert.equal(rev.outcome, 'editor-not-found')
  assert.equal((await snapshotOf(win)).fields.length, 0)
  // No compose control at all
  await load(win, `<!doctype html><html><body><main><p>Discuss the reading.</p><a href="https://lms.example.edu/x">Back</a></main></body></html>`)
  assert.equal((await revealWritingEditor(opsFor(win), { polls: 1, pollMs: 10 })).outcome, 'no-reveal-control')
}

async function mockPortalRegression(win: BrowserWindow, step: (name: string) => void = () => undefined): Promise<void> {
  const srv = await startMockPortalServer(0)
  try {
    // Real answer slots on the mock archetypes are never mistaken for non-answer controls.
    for (const p of ['/portal/quant-hw', '/portal/single-page-quiz', '/portal/step-wizard', '/portal/external-hw', '/portal/project-dropbox']) {
      step(`mockPortalRegression: load ${p}`)
      await win.loadURL(`${srv.url}${p}`)
      const raw = JSON.parse(await win.webContents.executeJavaScript(buildExtractorScript())) as DomPageSnapshot
      const dropped = analyzeNonAnswerControls(raw).dropped
      assert.equal(dropped.length, 0, `${p}: dropped ${dropped.map((d) => `${d.label} (${d.reason})`).join(', ')}`)
    }
    // The mock discussion: composer hidden behind "Reply to Thread"; "Post Reply" persists.
    step('mockPortalRegression: discussion reveal')
    await win.loadURL(`${srv.url}/portal/discussion`)
    const before = await snapshotOf(win)
    assert.equal(findWritingEditor(before.fields), null, 'no editor before the reveal')
    const rev = await revealWritingEditor(opsFor(win), { polls: 4, pollMs: 100 })
    assert.equal(rev.outcome, 'revealed', rev.reason)
    assert.equal(rev.control?.label, 'Reply to Thread')
    const map = await opsFor(win).captureActionMap()
    const post = map!.elements.find((e) => e.label === 'Post Reply')
    assert.ok(post && classifyControl(post).effect === 'persist')
    assert.equal(srv.getScorecard().discussion.posted, false)
  } finally {
    step('mockPortalRegression: server close')
    await win.loadURL('about:blank').catch(() => undefined)
    await srv.close()
  }
}

/**
 * Live 2026-12-10 (bucket D): a real discussion topic had a search box holding leftover text, a
 * "Sort by:" dropdown and a "Page Number" box set by the portal's scripts. The extractor counted all
 * three as "already answered", the page looked like a half-done question page, and the editor behind
 * "Start a New Thread" was never opened. Values are set after load, as a portal's scripts would.
 */
async function answeredNonAnswerControlsFlow(win: BrowserWindow): Promise<void> {
  const html = `<!doctype html><html><body><main>
    <h1>Week 16: What Was Your Biggest Takeaway? (Discussion Post)</h1>
    <p>Share your biggest takeaway from the course in a new thread and reply to two classmates.</p>
    <button type="button" id="start">Start a New Thread</button>
    <div><input type="search" id="q" aria-label="topic" placeholder="Search Week 16 discussion"></div>
    <label for="sort">Sort by:</label>
    <select id="sort"><option value="">Choose…</option><option value="recent">Most Recent Activity</option><option value="old">Oldest First</option><option value="unread">Unread</option></select>
    <label for="pg">Page Number</label><input type="text" id="pg">
    <article><h3>Environmental Impacts</h3><p>A classmate's post.</p></article>
  </main></body></html>`
  await load(win, html)
  await win.webContents.executeJavaScript(
    "document.getElementById('q').value='Takeaway';document.getElementById('sort').value='recent';document.getElementById('pg').value='1';'ok'"
  )
  const snap = await snapshotOf(win)
  assert.equal(snap.fields.length, 0, 'no answer fields on a discussion topic')
  assert.equal(snap.alreadyAnsweredCount, 0, `search/sort/page values are not answers (got ${snap.alreadyAnsweredCount})`)
  const reasons = (snap.nonAnswerControls || []).map((c) => c.reason).sort()
  assert.deepEqual(reasons, ['pagination', 'search', 'sort-or-view'])
  // Same gate the task run uses: this page is NOT already a question page, so the reveal step runs.
  const looksLikeQuestionPage = (snap.stepSubmitGroups?.length ?? 0) > 0 || snap.fields.length >= 2 || snap.alreadyAnsweredCount >= 2
  assert.ok(!looksLikeQuestionPage, 'discussion topic must not look like an answered question page')

  // A genuinely answered question still counts.
  await load(win, `<!doctype html><html><body><form><p>1. What is 6 x 7?</p><label for="a1">Answer 1</label><input id="a1" type="text">
    <p>2. Name the capital of France.</p><label for="a2">Answer 2</label><input id="a2" type="text"></form></body></html>`)
  await win.webContents.executeJavaScript("document.getElementById('a1').value='42';'ok'")
  const quiz = await snapshotOf(win)
  assert.equal(quiz.alreadyAnsweredCount, 1, 'a real answered question is still counted')
  assert.equal(quiz.fields.length, 1)
}

/** Live 2026-12-10: a drafted discussion post scored "file-deliverable, paper" and ground FAIL. */
function writingScorecardUnits(): void {
  const card = scoreStages(
    evidenceFromTaskRun({
      title: 'Answer the question of the week in a discussion post',
      completionMode: 'fill-and-review',
      events: [
        { event: 'task_open' },
        { event: 'grounding', sources: [{ title: 'Week 16 To-Do List', sourceKind: 'page' }, { title: 'Course Syllabus', sourceKind: 'pdf' }] },
        { event: 'writing_draft_only', why: 'no compose or reply button on the page', drafted: true, chars: 1094 }
      ],
      deliverable: { kind: 'docx', files: [{ label: 'Discussion post draft (.txt)', kind: 'docx' }], humanSteps: [] },
      finalStatus: 'flagged',
      note: "Couldn't find where to write the discussion post — draft saved.",
      filledCount: 0,
      totalFields: 0
    })
  )
  const line = (stage: string) => card.lines.find((l) => l.stage === stage)!
  assert.match(line('classify').reason, /open-writing/, `classify: ${line('classify').reason}`)
  assert.doesNotMatch(line('classify').reason, /paper|file-deliverable/)
  assert.equal(line('ground').result, 'pass', `ground: ${line('ground').reason}`)
  // Local Moodle 2026-12-12: a post kept off a page that saves while typing said "no files built"
  // and "no written output" beside the file it had written
  assert.match(line('render').reason, /1 file written \(Discussion post draft/, `render: ${line('render').reason}`)
  assert.equal(line('render').result, 'n/a')
  assert.doesNotMatch(line('write').reason, /no written output/, `write: ${line('write').reason}`)

  // Same run: answers for a page's one text box, kept in a file, scored "file-deliverable, paper"
  const held = scoreStages(
    evidenceFromTaskRun({
      title: 'Week 1 Response',
      completionMode: 'fill-and-review',
      events: [{ event: 'task_open' }, { event: 'answers_prepared', cause: 'autosave', answers: 1, writing: false }],
      deliverable: { kind: 'paper', files: [{ label: 'Prepared answers (.txt)', kind: 'docx' }], humanSteps: [] },
      finalStatus: 'flagged',
      note: "This page saves answers as soon as they're typed, so the app didn't enter them.",
      filledCount: 0,
      totalFields: 1
    })
  )
  const heldLine = (stage: string) => held.lines.find((l) => l.stage === stage)!
  assert.doesNotMatch(heldLine('classify').reason, /paper|file-deliverable/, `classify: ${heldLine('classify').reason}`)
  assert.match(heldLine('render').reason, /1 file written \(Prepared answers/, `render: ${heldLine('render').reason}`)
  assert.equal(heldLine('render').result, 'n/a')
}

/**
 * Live 2026-12-10: in a background tab, "Start a New Thread" left the portal on "Loading ..." — its
 * editor only renders on screen. Simulated: the editor is built only once the page is "shown".
 */
async function editorNeedsVisibleFlow(win: BrowserWindow): Promise<void> {
  const html = `<!doctype html><html><body><main>
    <h1>Week 16: Biggest Takeaway (Discussion Post)</h1><p>Start a new thread with your biggest takeaway.</p>
    <div id="slot"></div><button type="button" id="start">Start a New Thread</button>
    <script>
      window.__shown = false;
      function build(){ document.getElementById('slot').innerHTML = '<label for="s">Subject</label><input id="s" type="text"><label for="b">Message</label><textarea id="b"></textarea>'; }
      document.getElementById('start').addEventListener('click', function(){
        document.getElementById('slot').textContent = 'Loading ...';
        if (window.__shown) build(); else window.__pending = build;
      });
      window.__show = function(){ window.__shown = true; if (window.__pending) { window.__pending(); window.__pending = null; } };
    </script></main></body></html>`
  const task = detectOpenWritingTask({ title: 'Answer the question of the week in a discussion post', itemType: 'Discussion Post' })
  assert.ok(task.isWriting)

  // Without a way to show the page: honest "no editor".
  await load(win, html)
  const hidden = await revealWritingEditor({ ...opsFor(win) }, { polls: 4, pollMs: 60 })
  assert.equal(hidden.outcome, 'editor-not-found', hidden.reason)

  // With it: the page is shown once, the editor renders, and the reveal succeeds.
  await load(win, html)
  let shown = 0
  const visible = await revealWritingEditor(
    {
      ...opsFor(win),
      ensureVisible: async () => {
        shown++
        await win.webContents.executeJavaScript('window.__show(); true')
        return 'visible'
      }
    },
    { polls: 4, pollMs: 60 }
  )
  assert.equal(visible.outcome, 'revealed', visible.reason)
  assert.equal(shown, 1, 'page is brought forward once')
  assert.match(visible.reason, /on screen/)

  // The page is shown BEFORE the click (showing it afterwards did not resume a stalled load live).
  await load(win, html)
  const order: string[] = []
  const ops = opsFor(win)
  const ordered = await revealWritingEditor(
    {
      ...ops,
      ensureVisible: async () => {
        order.push('show')
        await win.webContents.executeJavaScript('window.__show(); true')
        return 'visible'
      },
      click: async (id) => {
        order.push('click')
        return ops.click(id)
      }
    },
    { polls: 4, pollMs: 60 }
  )
  assert.equal(ordered.outcome, 'revealed', ordered.reason)
  assert.deepEqual(order, ['show', 'click'])
}

export const suite: TestSuite = {
  name: 'Open writing + persist gate + non-answer controls (forum reveal, shadow-root rich editor, Review first never posts)',
  run: async (ctx) => {
    persistGateTable()
    nonAnswerUnits()
    writingDetectionUnits()
    onePieceUnits()
    writingScorecardUnits()
    const win = ctx.newWindow()
    const step = ctx.step ?? (() => undefined)
    step('onePiecePageFlow')
    await onePiecePageFlow(win)
    step('chooserOpensEditorFlow')
    await chooserOpensEditorFlow(win)
    step('answeredNonAnswerControlsFlow')
    await answeredNonAnswerControlsFlow(win)
    step('editorNeedsVisibleFlow')
    await editorNeedsVisibleFlow(win)
    step('forumPageFlow')
    await forumPageFlow(win)
    step('editorMissingFlow')
    await editorMissingFlow(win)
    step('mockPortalRegression')
    await mockPortalRegression(win, step)
  }
}
