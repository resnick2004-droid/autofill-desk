/**
 * What a course page turns out to be once it is opened, and where an assignment sits when the
 * table of contents lists it under another name (PLAN.md B6). Invented pages and courses only.
 *
 *  1. The material-page script, on invented pages in a hidden window: text inside open shadow
 *     roots is the page's text; `holds` counts what a student would act on, by structure.
 *  2. `learnedActivityOf`: a page is an activity by where it lands, or by holding nothing to act
 *     on but boxes to tick and little text beside them.
 *  3. Selection: an assignment placed by the title of the page it opens; a name a whole series
 *     of items goes by names none of them.
 *  4. Gather: a page that turned out to be an activity is never unit or course material, and its
 *     read does not use up the reads of material.
 *  5. Replay: a saved page that ended on a page of the browser's own, and a script that never
 *     answers, do not hold a replay.
 *
 * Zero network, zero API use.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BrowserWindow } from 'electron'
import { CourseCaptureStore, createReplayBrowser, type ReplayMiss, type ReplayWindow } from '../../electron/services/autofill/bench/course-capture'
import type { BrowserTabTarget } from '../../electron/services/autofill/browser/types'
import { gatherCourseFirstContext } from '../../electron/services/autofill/portal/course/course-first-grounding'
import { selectForAssignment } from '../../electron/services/autofill/portal/course/course-select'
import { CourseSnapshotStore } from '../../electron/services/autofill/portal/course/course-snapshot-store'
import {
  COURSE_SO_FAR_MAX_NEW_READS,
  type AssignmentRef,
  type CourseActivityKind,
  type CourseNode,
  type CourseSource,
  type CourseSourceContext,
  type CourseTree,
  type DocumentText
} from '../../electron/services/autofill/portal/course/course-source'
import { CHECKLIST_TEXT_PER_BOX, learnedActivityOf } from '../../electron/services/autofill/portal/course/outline-source'
import { buildWholeMaterialPageScript, type MaterialPageRead } from '../../electron/services/autofill/portal/fallback/reactive-grounding'
import type { SuiteContext, TestSuite } from './suites'

// ─────────────────────────────────────────────────────────────────────────────────────────────
// 1. The material-page script
// ─────────────────────────────────────────────────────────────────────────────────────────────

async function readPage(win: BrowserWindow, body: string): Promise<MaterialPageRead> {
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(`<!doctype html><html><head><meta charset="utf-8"><title>t</title></head><body>${body}</body></html>`))
  return JSON.parse(String(await win.webContents.executeJavaScript(buildWholeMaterialPageScript()))) as MaterialPageRead
}

const SHADOW_LINE = 'Elasticity measures how much buyers change what they buy when the price moves.'
const LIGHT_LINE = 'These slides go with the second unit of the course.'
/** A custom element whose text lives in an open shadow root, nested in a second one. */
const SHADOW_VIEWER =
  '<slide-viewer></slide-viewer><script>' +
  "customElements.define('slide-note', class extends HTMLElement { connectedCallback() { this.attachShadow({ mode: 'open' }).innerHTML = '<p>A note inside a second component.</p><p style=\"display:none\">Never shown to anyone.</p>' } });" +
  `customElements.define('slide-viewer', class extends HTMLElement { connectedCallback() { this.attachShadow({ mode: 'open' }).innerHTML = '<section><h2>Slide 1</h2><p>${SHADOW_LINE}</p><slide-note></slide-note></section>' } })` +
  '</script>'

async function pageScriptCases(ctx: SuiteContext): Promise<void> {
  const win = ctx.newWindow()

  ctx.step?.('text in open shadow roots')
  const shadow = await readPage(win, `<nav><a href="#">Course home</a></nav><main><h1>Unit 2 slides</h1><p>${LIGHT_LINE}</p>${SHADOW_VIEWER}</main>`)
  const text = shadow.bodyText || ''
  assert.ok(text.includes(SHADOW_LINE), `text inside a web component is the page's text: ${text}`)
  assert.ok(text.includes('A note inside a second component.'), 'a component inside a component too')
  assert.ok(text.includes(LIGHT_LINE) && text.includes('Unit 2 slides'), 'the ordinary text is kept')
  assert.ok(!text.includes('Never shown'), 'what is not rendered is not read')
  assert.ok(!text.includes('Course home'), 'only the main content is read')
  assert.ok(text.indexOf('Slide 1') < text.indexOf(SHADOW_LINE), 'in reading order, one line per block')
  assert.deepEqual(shadow.holds, { checkboxes: 0, fields: 0, files: 0, frames: [] })

  const plain = await readPage(win, `<main><h1>Reading</h1><p>${LIGHT_LINE}</p><p>A second paragraph.</p></main>`)
  assert.equal(plain.bodyText, `Reading\n${LIGHT_LINE}\nA second paragraph.`, 'a page with no shadow root reads as before')
  assert.deepEqual(plain.holds, { checkboxes: 0, fields: 0, files: 0, frames: [] })

  ctx.step?.('what a page holds to act on')
  const todo = await readPage(
    win,
    '<header><form role="search"><input type="search" name="q"><input type="text" name="q2"></form></header>' +
      '<main><h1>To do this week</h1><ul>' +
      '<li><label><input type="checkbox"> Read the chapter</label></li>' +
      '<li><label><input type="checkbox" checked> Watch the lecture</label></li>' +
      '<li><span role="checkbox" aria-checked="false" tabindex="0">Post once</span></li>' +
      '<li><label><input type="checkbox" disabled> Locked for now</label></li>' +
      '<li style="display:none"><label><input type="checkbox"> Not shown</label></li>' +
      '</ul><input type="hidden" name="token" value="x"><button type="button">Save</button></main>'
  )
  assert.deepEqual(todo.holds, { checkboxes: 3, fields: 0, files: 0, frames: [] }, 'boxes a student can tick; none in page chrome, disabled or not shown; a button is not a place to answer')

  const quiz = await readPage(
    win,
    '<main><h1>Check yourself</h1><form><fieldset><legend>1.</legend><label><input type="radio" name="a"> One</label><label><input type="radio" name="a"> Two</label></fieldset>' +
      '<label>2. <textarea></textarea></label><label>3. <select><option>x</option></select></label><div contenteditable="true">4.</div><label><input type="checkbox"> I agree</label></form></main>'
  )
  assert.deepEqual(quiz.holds, { checkboxes: 1, fields: 5, files: 0, frames: [] }, 'choices, text boxes, lists and editors are places to answer')

  const handIn = await readPage(
    win,
    '<main><h1>Hand in</h1><p>Upload your report.</p><input type="file" style="display:none" id="f"><button type="button">Choose a file</button>' +
      '<iframe src="http://127.0.0.1:1/dropbox/42/frame"></iframe><iframe src="about:blank"></iframe><iframe src="http://127.0.0.1:1/dropbox/42/frame"></iframe></main>'
  )
  assert.deepEqual(handIn.holds, { checkboxes: 0, fields: 0, files: 1, frames: ['http://127.0.0.1:1/dropbox/42/frame'] }, 'a hidden file input still counts; frames listed once, web addresses only')

  const shadowControls = await readPage(
    win,
    '<main><h1>List</h1><tick-list></tick-list><script>' +
      "customElements.define('tick-list', class extends HTMLElement { connectedCallback() { this.attachShadow({ mode: 'open' }).innerHTML = '<label><input type=\"checkbox\"> One</label><label><input type=\"checkbox\"> Two</label>' } })" +
      '</script></main>'
  )
  assert.deepEqual(shadowControls.holds, { checkboxes: 2, fields: 0, files: 0, frames: [] }, 'controls inside a web component are counted')
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// 2. What an opened page turned out to be
// ─────────────────────────────────────────────────────────────────────────────────────────────

function learnedCases(): void {
  const courseUrl = 'https://portal.example/course/9/home'
  const url = 'https://portal.example/course/9/content/item/77/view'
  const holds = (p: Partial<NonNullable<MaterialPageRead['holds']>>): NonNullable<MaterialPageRead['holds']> => ({ checkboxes: 0, fields: 0, files: 0, frames: [], ...p })
  const of = (p: { landedUrl?: string; holds?: MaterialPageRead['holds'] }): CourseActivityKind | null => learnedActivityOf({ url, courseUrl, ...p })

  assert.equal(of({}), null, 'nothing known: not an activity')
  assert.equal(of({ landedUrl: url, holds: holds({}) }), null, 'a page of text')
  // Where it lands
  assert.equal(of({ landedUrl: 'https://portal.example/course/9/quizzes/12/take' }), 'quiz', 'the entry led to a quiz')
  assert.equal(of({ landedUrl: 'https://portal.example/course/9/external_tools/5' }), 'tool', 'the entry led to an outside tool')
  assert.equal(of({ landedUrl: url, holds: holds({ frames: ['https://portal.example/course/9/discussions/4'] }) }), 'discussion', 'a frame of the course site that is an activity')
  assert.equal(of({ landedUrl: url, holds: holds({ frames: ['https://portal.example/course/9/quizzes/3/summary'] }) }), 'quiz')
  assert.equal(of({ landedUrl: url, holds: holds({ frames: ['https://portal.example/course/9/external_tools/retrieve', 'https://portal.example/lti/launch/8'] }) }), null, 'a lecture that shows its video or slides through an outside tool stays material')
  assert.equal(of({ landedUrl: url, holds: holds({ frames: ['https://video.example/quizzes/1'] }) }), null, 'a frame of another site says nothing')
  assert.equal(of({ landedUrl: 'https://elsewhere.example/quizzes/1' }), null, 'another site’s address says nothing')
  // What it holds
  assert.equal(of({ landedUrl: url, holds: holds({ checkboxes: 2 }), textChars: 300 }), 'checklist', 'nothing to act on but boxes to tick')
  assert.equal(of({ landedUrl: url, holds: holds({ checkboxes: 5 }), textChars: 5 * CHECKLIST_TEXT_PER_BOX }), 'checklist')
  assert.equal(of({ landedUrl: url, holds: holds({ checkboxes: 1 }), textChars: 100 }), null, 'one box is not a list')
  assert.equal(of({ landedUrl: url, holds: holds({ checkboxes: 4, fields: 1 }), textChars: 300 }), null, 'boxes beside a place to answer: not a to-do list')
  assert.equal(of({ landedUrl: url, holds: holds({ checkboxes: 2 }), textChars: 6000 }), null, 'a lecture with two switches (captions, expand all) stays material')
  assert.equal(of({ landedUrl: url, holds: holds({ checkboxes: 4 }), textChars: 9000 }), null, 'a long page with one question of several boxes stays material')
  assert.equal(of({ landedUrl: url, holds: holds({ fields: 3 }), textChars: 4000 }), null, 'a lecture page with a comment box stays material')
  assert.equal(of({ landedUrl: url, holds: holds({ files: 1, fields: 1 }), textChars: 4000 }), null, 'a comment box with an attach button says nothing: a file input alone is not a hand-in')
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// 3. Selection
// ─────────────────────────────────────────────────────────────────────────────────────────────

const ORIGIN = 'https://lms.example.edu'
const COURSE_URL = `${ORIGIN}/course/640/home`
const COURSE = 'URB 240 Cities and Water'
/** Every entry of this course has the same kind of address, as a table of contents gives them. */
const entry = (id: number): string => `${ORIGIN}/course/640/content/${id}/view`

let seq = 0
function n(p: Partial<CourseNode> & Pick<CourseNode, 'id' | 'kind' | 'title'>): CourseNode {
  return { parentId: null, order: seq++, readable: p.kind === 'file', ...p }
}

const WEEKS = 6

/** Six weeks, each with a lecture page, a reading, a "To-Do List" and a quiz, all listed as pages. */
function weeklyCourse(): CourseTree {
  seq = 0
  const nodes: CourseNode[] = [n({ id: 'module:start', kind: 'module', title: 'Start Here' }), n({ id: 'file:syllabus', parentId: 'module:start', kind: 'file', title: 'URB 240 Syllabus', url: entry(1) })]
  const topics = ['Rivers', 'Canals', 'Harbours', 'Floods', 'Drought', 'Final Project Workshop']
  for (let w = 1; w <= WEEKS; w++) {
    const m = `module:w${w}`
    nodes.push(n({ id: m, kind: 'module', title: `Week ${w}: ${topics[w - 1]}` }))
    nodes.push(n({ id: `file:w${w}-lecture`, parentId: m, kind: 'file', title: `Week ${w}: Lecture Notes on ${topics[w - 1]}`, url: entry(w * 10 + 1) }))
    nodes.push(n({ id: `file:w${w}-reading`, parentId: m, kind: 'file', title: `${topics[w - 1]} Field Guide`, url: entry(w * 10 + 2) }))
    nodes.push(n({ id: `file:w${w}-todo`, parentId: m, kind: 'file', title: `Week ${w} To-Do List`, url: entry(w * 10 + 3) }))
    nodes.push(n({ id: `file:w${w}-check`, parentId: m, kind: 'file', title: `Week ${w} Self-Check`, url: entry(w * 10 + 4) }))
  }
  return { version: 1, sourceId: 'fake', courseName: COURSE, courseUrl: COURSE_URL, readAt: Date.UTC(2031, 3, 1), nodes }
}

function ref(p: Partial<AssignmentRef> & Pick<AssignmentRef, 'title'>): AssignmentRef {
  return { url: `${ORIGIN}/elsewhere/0`, pageText: '', isDeliverable: true, ...p }
}

function selectionCases(): void {
  const tree = weeklyCourse()
  // The checklist knows the work by a name and an address the table of contents does not carry
  const task = (p: Partial<AssignmentRef> = {}): AssignmentRef => ref({ title: 'FINAL PROJECT PRESENTATION', url: `${ORIGIN}/course/640/dropbox/55/submit`, pageText: 'Hand in your slides here.', ...p })
  const placed = (p: Partial<AssignmentRef> = {}) => selectForAssignment(tree, task(p)).placement

  assert.equal(placed().how, 'none', 'no name or address in common: not placed')
  for (const pageTitle of ['Week 6 To-Do List - URB 240 Cities and Water', 'Week 6 To-Do List | Portal', 'URB 240: Week 6 To-Do List', 'Week 6 To-Do List']) {
    const p = placed({ pageTitle })
    assert.deepEqual([p.how, p.nodeId, p.moduleId], ['page-title', 'file:w6-todo', 'module:w6'], `placed by the title of the page it opens: ${pageTitle}`)
  }
  assert.equal(placed({ pageTitle: 'Week 6: Lecture Notes on Final Project Workshop - URB 240' }).nodeId, 'file:w6-lecture', 'a title with a separator of its own is matched whole')
  assert.equal(placed({ pageTitle: 'Portal - Sign in' }).how, 'none')
  assert.equal(placed({ pageTitle: 'To-Do List - URB 240' }).how, 'none', 'a name that is no listed entry’s whole title places nothing')
  assert.equal(placed({ pageTitle: 'Start Here - URB 240' }).how, 'none', 'a unit is not where a page sits')

  // A page title very often ends with the course's name: an item called after the course is not
  // where the page sits
  const namesake: CourseTree = { ...tree, nodes: [...tree.nodes, n({ id: 'file:book', parentId: 'module:start', kind: 'file', title: 'Cities and Water', url: entry(997) }), n({ id: 'file:overview', parentId: 'module:start', kind: 'file', title: 'URB 240 Cities and Water: Overview', url: entry(996) })] }
  assert.equal(selectForAssignment(namesake, task({ pageTitle: 'Final Hand-in Form - Cities and Water' })).placement.how, 'none', 'an item named by part of the course name')
  assert.equal(selectForAssignment(namesake, task({ pageTitle: 'Final Hand-in Form - URB 240 Cities and Water: Overview' })).placement.how, 'none', 'an item whose title holds the course name')
  assert.equal(selectForAssignment(namesake, task({ pageTitle: 'Week 6 To-Do List - URB 240 Cities and Water' })).placement.nodeId, 'file:w6-todo')

  // Two entries of one title: neither
  const twice: CourseTree = { ...tree, nodes: [...tree.nodes, n({ id: 'file:w6-todo-again', parentId: 'module:w5', kind: 'file', title: 'Week 6 To-Do List', url: entry(999) })] }
  assert.equal(selectForAssignment(twice, task({ pageTitle: 'Week 6 To-Do List - URB 240' })).placement.how, 'none', 'a title two entries carry places nothing')
  // A short title is too little to go by; a checklist or an outside link is never the place
  const short: CourseTree = { ...tree, nodes: [...tree.nodes, n({ id: 'file:notes', parentId: 'module:w2', kind: 'file', title: 'Notes', url: entry(998) }), n({ id: 'checklist:w2', parentId: 'module:w2', kind: 'checklist', title: 'Canal Walk Checklist' }), n({ id: 'link:w2', parentId: 'module:w2', kind: 'link', title: 'City Water Atlas', url: 'https://atlas.example.org/', readable: false })] }
  for (const pageTitle of ['Notes - URB 240', 'Canal Walk Checklist - URB 240', 'City Water Atlas - URB 240']) {
    assert.equal(selectForAssignment(short, task({ pageTitle })).placement.how, 'none', pageTitle)
  }
  // An address or a title in common still wins over the page's title
  assert.equal(selectForAssignment(tree, ref({ title: 'Anything', url: entry(23), pageTitle: 'Week 6 To-Do List' })).placement.how, 'address')

  // A name a whole series goes by names none of its items; the whole title names one
  const named = (pageText: string): string[] =>
    selectForAssignment(tree, task({ pageTitle: 'Week 6 To-Do List - URB 240', pageText }))
      .picks.filter((p) => p.role === 'named' && /name it by title/.test(p.reason))
      .map((p) => p.nodeId)
  assert.deepEqual(named('Tick off everything on the To-Do List before you hand in. Take the Self-Check first.'), [], 'six lists and six checks share the name: none is named')
  assert.deepEqual(named('Look again at the To-Do List of last week (the Week 3 To-Do List) and the Harbours Field Guide.').sort(), ['file:w3-reading', 'file:w3-todo'], 'the whole title, unit and all, names one; a title of its own names as before')
  // Two items sharing a name are still named by it (a handout and its copy)
  const pair: CourseTree = {
    ...tree,
    nodes: [...tree.nodes, n({ id: 'file:guide-1', parentId: 'module:w1', kind: 'file', title: 'Week 1 Project Style Guide', url: entry(901) }), n({ id: 'file:guide-2', parentId: 'module:w4', kind: 'file', title: 'Week 4 Project Style Guide', url: entry(902) })]
  }
  assert.deepEqual(
    selectForAssignment(pair, task({ pageText: 'Follow the Project Style Guide.' }))
      .picks.filter((p) => p.role === 'named')
      .map((p) => p.nodeId),
    ['file:guide-1', 'file:guide-2']
  )
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// 4. Gather
// ─────────────────────────────────────────────────────────────────────────────────────────────

const body = (label: string, chars = 2400): string => `${label}. ${'A city keeps its water in rivers, canals and harbours, and each one needs looking after. '.repeat(Math.ceil(chars / 88))}`.slice(0, chars)
const page = (text: string): DocumentText => ({ text, quality: 'text', kind: 'html', byteLength: text.length })

/** A reader that, like the outline reader, says what a page turned out to be when it is opened. */
function learningSource(tree: () => CourseTree, read: string[], textOf: (node: CourseNode) => string = (node) => body(node.title)): CourseSource {
  return {
    id: 'fake',
    canServe: (u) => u.startsWith(ORIGIN),
    listCourse: async () => tree(),
    readItem: async (_t, node) => {
      read.push(node.id)
      const activity: CourseActivityKind | null = /To-Do List$/.test(node.title) ? 'checklist' : /Self-Check$/.test(node.title) ? 'quiz' : null
      return { nodeId: node.id, doc: page(textOf(node)), ...(activity ? { activity } : {}) }
    }
  }
}

function sourceCtx(logs: string[]): CourseSourceContext {
  return {
    fetch: {
      get: async () => {
        throw new Error('no network in tests')
      }
    },
    readDocument: async () => ({ text: '', quality: 'empty', kind: 'unknown', byteLength: 0 }),
    signal: new AbortController().signal,
    onLog: (_lvl, msg) => logs.push(msg)
  }
}

async function gatherCases(dir: string): Promise<void> {
  const course = { name: COURSE, courseUrl: COURSE_URL }

  // A weekly item in a teaching unit: its unit's lecture and reading are material; the unit's
  // to-do list and quiz, opened as pages like the rest, are not
  {
    const read: string[] = []
    const logs: string[] = []
    const r = await gatherCourseFirstContext({
      course,
      assignment: ref({ title: 'Week 3 Reflection', url: `${ORIGIN}/course/640/dropbox/33/submit`, pageText: 'Write a reflection on Week 3.' }),
      sources: [learningSource(weeklyCourse, read)],
      store: new CourseSnapshotStore(join(dir, 'weekly')),
      ctx: sourceCtx(logs)
    })
    assert.ok(r, logs.join(' / '))
    const packed = r.packed.map((s) => s.nodeId)
    assert.ok(packed.includes('file:w3-lecture') && packed.includes('file:w3-reading'), `the unit's teaching pages are in: ${packed.join(', ')}`)
    assert.ok(!packed.includes('file:w3-todo') && !packed.includes('file:w3-check'), `the unit's to-do list and quiz are not material: ${packed.join(', ')}`)
    const why = r.left.filter((l) => l.nodeId === 'file:w3-todo' || l.nodeId === 'file:w3-check').map((l) => l.why)
    assert.equal(why.length, 2)
    assert.ok(why.every((w) => /a page the student acts on/.test(w)), why.join(' / '))
  }

  // The assignment's own page is an activity and is still its instructions; the rest of the course's
  // to-do lists and quizzes, met while the course so far is read, are left out
  {
    const read: string[] = []
    const logs: string[] = []
    const r = await gatherCourseFirstContext({
      course,
      assignment: ref({ title: 'FINAL PROJECT PRESENTATION', url: `${ORIGIN}/course/640/dropbox/55/submit`, pageText: 'Hand in your slides here.', pageTitle: 'Week 6 To-Do List - URB 240' }),
      // The workshop week teaches almost nothing of its own, so the work draws on the course so far
      sources: [
        learningSource(weeklyCourse, read, (node) =>
          node.id === 'file:w6-todo' ? body('This week: present your final project in eight slides, one per city, and hand in the file') : /^file:w6-/.test(node.id) ? body(node.title, 300) : body(node.title)
        )
      ],
      store: new CourseSnapshotStore(join(dir, 'own')),
      ctx: sourceCtx(logs)
    })
    assert.ok(r, logs.join(' / '))
    assert.ok(logs.some((l) => /placed by page-title/.test(l)), logs.join(' / '))
    const own = r.packed.find((s) => s.nodeId === 'file:w6-todo')
    assert.equal(own?.role, 'instructions', `the page the assignment opens is its instructions: ${r.packed.map((s) => `${s.role}:${s.nodeId}`).join(', ')}`)
    const others = r.packed.filter((s) => /-todo$|-check$/.test(s.nodeId || '') && s.nodeId !== 'file:w6-todo')
    assert.deepEqual(others.map((s) => s.nodeId), [], 'no other week’s to-do list or quiz is packed')
    assert.ok(r.packed.some((s) => /-lecture$|-reading$/.test(s.nodeId || '')), 'the course so far gives its teaching pages')
    assert.ok(logs.some((l) => /left out as pages the student acts on/.test(l)), logs.join(' / '))
  }

  // Reads of activity pages do not use up the reads of material: a course of more teaching pages
  // than one run may read anew, with as many activity pages among them
  {
    const big = (): CourseTree => {
      seq = 0
      const nodes: CourseNode[] = []
      const weeks = COURSE_SO_FAR_MAX_NEW_READS / 2 + 2
      for (let w = 1; w <= weeks; w++) {
        const m = `module:w${w}`
        nodes.push(n({ id: m, kind: 'module', title: `Week ${w}: Topic ${w}` }))
        nodes.push(n({ id: `file:w${w}-todo`, parentId: m, kind: 'file', title: `Week ${w} To-Do List`, url: entry(w * 10 + 3) }))
        nodes.push(n({ id: `file:w${w}-lecture`, parentId: m, kind: 'file', title: `Week ${w}: Lecture Notes ${w}`, url: entry(w * 10 + 1) }))
      }
      return { version: 1, sourceId: 'fake', courseName: COURSE, courseUrl: COURSE_URL, readAt: Date.UTC(2031, 3, 1), nodes }
    }
    const read: string[] = []
    const logs: string[] = []
    const r = await gatherCourseFirstContext({
      course,
      assignment: ref({ title: 'Course Portfolio', pageText: 'Collect what you have learned in the whole course.' }),
      sources: [learningSource(big, read, (node) => body(node.title, 1800))],
      store: new CourseSnapshotStore(join(dir, 'big')),
      ctx: sourceCtx(logs)
    })
    assert.ok(r, logs.join(' / '))
    const lectures = read.filter((id) => /-lecture$/.test(id)).length
    const lists = read.filter((id) => /-todo$/.test(id)).length
    assert.ok(lectures > COURSE_SO_FAR_MAX_NEW_READS / 2, `more teaching pages are read than when a to-do list cost a read each: ${lectures} lectures, ${lists} lists`)
    assert.ok(lectures <= COURSE_SO_FAR_MAX_NEW_READS && lists <= COURSE_SO_FAR_MAX_NEW_READS, 'each kind has its own limit')
    assert.ok(!r.packed.some((s) => /-todo$/.test(s.nodeId || '')), 'no to-do list is packed')
  }
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// 5. Replay
// ─────────────────────────────────────────────────────────────────────────────────────────────

async function replayCases(dir: string): Promise<void> {
  const courseUrl = 'https://portal.example/course/9/home'
  const failed = 'https://portal.example/course/9/content/item/5/view'
  const slow = 'https://portal.example/course/9/content/item/6/view'
  const store = new CourseCaptureStore(join(dir, 'capture'), { course: 'Any', courseUrl, assignments: [] })
  // A live tab that ended on the browser's own error page was saved as it was
  assert.ok(store.putPage(failed, JSON.stringify({ url: 'chrome-error://chromewebdata/', title: '', html: '<!DOCTYPE html><html><body></body></html>', frames: [] })))
  assert.ok(store.putPage(slow, JSON.stringify({ url: slow, title: 'Slow', html: '<!DOCTYPE html><html><body><main>Text</main></body></html>', frames: [] })))

  const made: Array<{ loaded: string[]; ran: number; destroyed: boolean }> = []
  const makeWindow = (): ReplayWindow => {
    const w = { loaded: [] as string[], ran: 0, destroyed: false }
    made.push(w)
    return {
      load: async (url) => {
        w.loaded.push(url)
      },
      // A page that never finishes loading: its script never answers
      run: () => {
        w.ran++
        return new Promise<unknown>(() => undefined)
      },
      destroy: () => {
        w.destroyed = true
      }
    }
  }
  const misses: ReplayMiss[] = []
  const replay = createReplayBrowser({ store, makeWindow, setServing: () => undefined, misses, scriptTimeoutMs: 60 })
  const from: BrowserTabTarget = { appName: 'test', engine: 'chromium', windowId: '1', tabId: '0', url: '', title: '' }
  const signal = new AbortController().signal
  try {
    const tab = await replay.open(from, failed, signal, 5000)
    assert.ok(tab, 'the saved tab is given back as it was')
    assert.ok(tab.url.startsWith('chrome-error:'))
    assert.equal(made.length, 0, 'nothing is loaded for a page of the browser’s own')
    assert.equal(await replay.read(tab, 'document.title'), '', 'no script answers on it')
    assert.deepEqual(misses, [], 'the page is in the capture: not a miss')

    const started = Date.now()
    const slowTab = (await replay.open(from, slow, signal, 5000))!
    assert.equal(await replay.read(slowTab, 'document.title'), '', 'a script that never answers counts as unanswered')
    assert.ok(Date.now() - started < 5000, 'and does not hold the replay')
    assert.equal(made[0].ran, 1)
    assert.equal(await replay.read(slowTab, 'document.title'), '')
    assert.equal(made[0].ran, 1, 'nothing more is asked of a tab whose page did not answer')
    assert.ok(await replay.navigate(slowTab, slow, signal, 5000))
    assert.equal(await replay.read(slowTab, 'document.title'), '')
    assert.equal(made[0].ran, 2, 'until it shows a page again')

    // A tab that goes from a page to a failed one gives up its window
    const moved = await replay.navigate(slowTab, failed, signal, 5000)
    assert.ok(moved && made[0].destroyed, 'the window of a tab that ended on a failed page is closed')
    assert.equal(await replay.read(moved, 'document.title'), '')
  } finally {
    replay.closeAll()
  }
}

export const suite: TestSuite = {
  name: 'course pages that are activities, page-title placement, series names (B6)',
  run: async (ctx) => {
    const dir = mkdtempSync(join(tmpdir(), 'course-activity-pages-'))
    try {
      await pageScriptCases(ctx)
      ctx.step?.('learned activity')
      learnedCases()
      ctx.step?.('selection')
      selectionCases()
      ctx.step?.('gather')
      await gatherCases(dir)
      ctx.step?.('replay')
      await replayCases(dir)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
    console.log('  ✓ course activity pages: shadow-root text, page holds, learned activity, page-title placement, series names, gather, replay guard')
  }
}
