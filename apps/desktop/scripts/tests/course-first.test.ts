/**
 * Course-first grounding (docs/archive/roadmap-2026-12-13.md R2): place an assignment in an invented course tree,
 * select by rule, read and pack whole sources inside a budget, save the course on disk.
 * Invented, generic course trees only (no portal, no school); a temp folder for the store;
 * zero network/API use.
 */
import { CourseModel } from '../../electron/services/autofill/portal/course-model/course-model'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  DOCUMENT_READER_VERSION,
  isStaleRead,
  COURSE_PACKAGE_MIN_SOURCE_CHARS,
  COURSE_TREE_MAX_AGE_MS,
  pageMark,
  type AssignmentRef,
  type CourseNode,
  type CourseSource,
  type CourseSourceContext,
  type CourseTree,
  type DocumentText
} from '../../electron/services/autofill/portal/course/course-source'
import {
  carriedOutsideAddress,
  ASSIGNMENT_PAGE_ID,
  authorYearRefsIn,
  isOutsideMaterialLink,
  isSameItemAddress,
  namedUnitsIn,
  selectForAssignment,
  titleCores
} from '../../electron/services/autofill/portal/course/course-select'
import { courseKeyOf } from '../../electron/services/autofill/portal/course-model/tree-store'
import {
  isSamePageText,
  detectMissingQuestion,
  fairShares,
  gatherCourseFirstContext,
  instructionsHoldQuestion,
  spreadExtract
} from '../../electron/services/autofill/portal/course/course-first-grounding'
import { parsePackageBlocks, splitMaterialSources } from '../../electron/services/autofill/eval/package-blocks'
import { buildDocxBuffer, buildSpeakerScriptMarkdown, detectDeliverablePage } from '../../electron/services/autofill/portal/deliver/deliverable-engine'
import { readDocument } from '../../electron/services/autofill/portal/documents/document-reader'
import {
  addressedLines,
  findPeopleLists,
  identityCandidatesFromMenu,
  identityCandidatesFromPage,
  itemStrength,
  labelFit,
  listsNaming,
  resolveStudentShare,
  OTHERS_SHARE_MARK,
  OWN_SHARE_MARK,
  STUDENT_SHARE_NOTE_TITLE
} from '../../electron/services/autofill/portal/course/student-share'
import type { TestSuite } from './suites'

const ORIGIN = 'https://lms.example.edu'
const COURSE_URL = `${ORIGIN}/course/501/home`
const COURSE = 'ECON 101 Principles of Something'
const T0 = Date.UTC(2026, 10, 1)

function n(p: Partial<CourseNode> & Pick<CourseNode, 'id' | 'kind' | 'title'>): CourseNode {
  return { parentId: null, order: 0, readable: p.kind === 'file', ...p }
}

const LONG_SERIES_INSTRUCTIONS =
  'Module 1 Video Reflection: each module ends with a short video reflection. Record a three to five minute ' +
  'video in which you explain one idea from the module in your own words, connect it to something you have ' +
  'seen in your own life, and pose one question you still have. Upload the video file or a share link to the ' +
  'module folder. Reflections are graded on clarity, use of course concepts and the connection you draw.'

function courseTree(readAt = T0): CourseTree {
  const nodes: CourseNode[] = [
    n({ id: 'module:start', kind: 'module', title: 'Start Here', order: 0 }),
    n({ id: 'file:syllabus', parentId: 'module:start', kind: 'file', title: 'Course Syllabus', fileName: 'syllabus.pdf', url: `${ORIGIN}/content/501/view?topic=1` }),
    n({ id: 'quiz:syllabus', parentId: 'module:start', kind: 'quiz', title: 'Syllabus Quiz', readable: true, order: 1 }),
    n({ id: 'file:paper-rubric', kind: 'file', title: 'Research Paper Rubric', order: 1 }),
    n({ id: 'module:m1', kind: 'module', title: 'Module 1: Introduction', order: 2, description: LONG_SERIES_INSTRUCTIONS }),
    n({ id: 'assignment:vr1', parentId: 'module:m1', kind: 'assignment', title: 'Module 1 Video Reflection', readable: false, url: `${ORIGIN}/dropbox/view?db=11&ou=501` }),
    n({ id: 'file:m1-slides', parentId: 'module:m1', kind: 'file', title: 'Module 1 Lecture Slides', fileName: 'm1.pptx', order: 1 }),
    n({ id: 'module:w3', kind: 'module', title: 'Week 3: Supply', order: 3 }),
    n({ id: 'file:w3a', parentId: 'module:w3', kind: 'file', title: 'Supply Curves Reading' }),
    n({ id: 'module:w5', kind: 'module', title: 'Week 5: Demand', order: 4 }),
    n({ id: 'file:w5a', parentId: 'module:w5', kind: 'file', title: 'Demand Shifts Reading' }),
    n({
      id: 'module:m8',
      kind: 'module',
      title: 'Module 8: Labor Markets',
      order: 5,
      description: 'This module covers labor markets. Answer the question posted on the class board.',
      descriptionLinks: [{ text: 'Class board', href: 'https://board.example.org/b/labor-q' }]
    }),
    n({ id: 'assignment:vr8', parentId: 'module:m8', kind: 'assignment', title: 'Module 8 Video Reflection', readable: false, url: `${ORIGIN}/dropbox/view?db=18&ou=501` }),
    n({ id: 'file:m8a', parentId: 'module:m8', kind: 'file', title: 'Labor Supply Notes', order: 1 }),
    n({ id: 'file:m8-key', parentId: 'module:m8', kind: 'file', title: 'Answer Key', order: 2, hidden: true }),
    n({ id: 'checklist:m8', parentId: 'module:m8', kind: 'checklist', title: 'Module 8 Checklist', order: 3, readable: true, description: 'Mark each item done.' }),
    n({ id: 'link:m8', parentId: 'module:m8', kind: 'link', title: 'Labor statistics portal', order: 4, url: 'https://data.example.gov/labor', readable: false }),
    n({ id: 'module:m8-sub', parentId: 'module:m8', kind: 'module', title: 'Module 8 Extra Readings', order: 5 }),
    n({ id: 'file:m8-sub-a', parentId: 'module:m8-sub', kind: 'file', title: 'Minimum Wage Case' }),
    n({ id: 'module:w9', kind: 'module', title: 'Week 9: Policy', order: 6 }),
    n({ id: 'file:w9a', parentId: 'module:w9', kind: 'file', title: 'Policy Tools Reading' }),
    n({ id: 'module:w12', kind: 'module', title: 'Week 12: Review', order: 7, hidden: true }),
    n({ id: 'file:w12a', parentId: 'module:w12', kind: 'file', title: 'Review Sheet' }),
    n({ id: 'module:refs', kind: 'module', title: 'Readings Library', order: 8 }),
    n({ id: 'file:okafor19', parentId: 'module:refs', kind: 'file', title: 'Wages and Work', fileName: 'Okafor_2019_Wages.pdf' }),
    n({ id: 'file:okafor15', parentId: 'module:refs', kind: 'file', title: 'Okafor 2015 Early Work', order: 1 }),
    n({ id: 'file:lindqvist', parentId: 'module:refs', kind: 'file', title: 'Lindqvist and Moreau 2021 - Unions', order: 2 }),
    n({ id: 'file:field-notes', parentId: 'module:refs', kind: 'file', title: 'Field Notes Assignment', fileName: 'Field Notes Assignment.docx', order: 3 })
  ]
  return { version: 1, sourceId: 'fake', courseName: COURSE, courseUrl: COURSE_URL, readAt, nodes }
}

function ref(p: Partial<AssignmentRef> & Pick<AssignmentRef, 'title'>): AssignmentRef {
  return { url: `${ORIGIN}/elsewhere/0`, pageText: '', isDeliverable: true, ...p }
}

function rolesOf(sel: ReturnType<typeof selectForAssignment>): string[] {
  return sel.picks.map((p) => `${p.role}:${p.nodeId}:${p.part}`)
}

// ─────────────────────────────────────────────────────────────────────────────────────────────

function addressCases(): void {
  const nodeUrl = `${ORIGIN}/dropbox/view?db=18&ou=501`
  assert.equal(isSameItemAddress(nodeUrl, `${ORIGIN}/dropbox/view?ou=501&isprv=0&db=18`), true, 'extra parameters in the assignment address are fine')
  assert.equal(isSameItemAddress(nodeUrl, `${ORIGIN}/dropbox/view?db=19&ou=501`), false, 'a different id is another item')
  assert.equal(isSameItemAddress(nodeUrl, `${ORIGIN}/dropbox/view?ou=501`), false, 'a missing node parameter is another item')
  assert.equal(isSameItemAddress(nodeUrl, `https://other.example.edu/dropbox/view?db=18&ou=501`), false, 'other origin')
  assert.equal(isSameItemAddress(`${ORIGIN}/a/b/`, `${ORIGIN}/a/b?x=1`), true, 'no node parameters: path decides')

  const t = courseTree()
  const byAddress = selectForAssignment(t, ref({ title: 'Something else entirely', url: `${ORIGIN}/dropbox/view?ou=501&db=18&isprv=0` }))
  assert.deepEqual(byAddress.placement, { nodeId: 'assignment:vr8', moduleId: 'module:m8', how: 'address' })

  const tAlt = courseTree()
  tAlt.nodes.find((x) => x.id === 'file:m8a')!.altUrls = [`${ORIGIN}/viewer/open?file=88`]
  const byAlt = selectForAssignment(tAlt, ref({ title: 'Anything', url: `${ORIGIN}/viewer/open?file=88&page=2` }))
  assert.deepEqual(byAlt.placement, { nodeId: 'file:m8a', moduleId: 'module:m8', how: 'address' }, 'an alternative address places too')
  assert.equal(byAlt.picks[0].nodeId, 'file:m8a')
  assert.equal(byAlt.picks[0].role, 'instructions')

  const byTitle = selectForAssignment(t, ref({ title: 'Module 8 Video Reflection - Assignment' }))
  assert.deepEqual(byTitle.placement, { nodeId: 'assignment:vr8', moduleId: 'module:m8', how: 'title' })

  const byNumber = selectForAssignment(t, ref({ title: 'Module 8 Quiz' }))
  assert.deepEqual(byNumber.placement, { nodeId: null, moduleId: 'module:m8', how: 'number' }, 'outer module wins over its same-number sub-module')
  const byPageNumber = selectForAssignment(t, ref({ title: 'Short Journal', pageText: 'Week 5 journal\nWrite a page.' }))
  assert.deepEqual(byPageNumber.placement, { nodeId: null, moduleId: 'module:w5', how: 'number' }, 'number from the first lines of the page')
  const hiddenNumber = selectForAssignment(t, ref({ title: 'Week 12 Journal' }))
  assert.equal(hiddenNumber.placement.how, 'none', 'a hidden module is never a placement')
  const none = selectForAssignment(t, ref({ title: 'Week 6 Journal' }))
  assert.deepEqual(none.placement, { nodeId: null, moduleId: null, how: 'none' })
  assert.equal(none.picks.some((p) => p.role === 'unit-material'), false)
}

function thinWeeklyCase(): void {
  const t = courseTree()
  const sel = selectForAssignment(
    t,
    ref({ title: 'Module 8 Video Reflection', url: `${ORIGIN}/dropbox/view?db=18&ou=501`, pageText: 'Submit your reflection here.' })
  )
  const roles = rolesOf(sel)
  assert.deepEqual(roles, [
    'unit-instructions:module:m8:description',
    'series-instructions:module:m1:description',
    'unit-material:file:m8a:content',
    'unit-material:file:m8-sub-a:content',
    'syllabus:file:syllabus:content'
  ])
  assert.ok(sel.picks.every((p) => p.reason.length > 10 && /\.$/.test(p.reason)), 'every pick has a plain one-sentence reason')
  assert.ok(!roles.some((r) => /m8-key|checklist/.test(r)), 'hidden and checklist nodes never picked')
  assert.ok(!roles.some((r) => /quiz:syllabus/.test(r)), 'a quiz named for the syllabus is not the syllabus')
  // Not thin: no series pick
  const full = selectForAssignment(t, ref({ title: 'Module 8 Video Reflection', pageText: LONG_SERIES_INSTRUCTIONS.replace('Module 1', 'Module 8') + ' '.repeat(3) + 'x'.repeat(200) }))
  assert.equal(full.picks.some((p) => p.role === 'series-instructions'), false)
  // Thick enough but refers back: the series is still picked
  const back = selectForAssignment(t, ref({ title: 'Module 8 Video Reflection', pageText: `${'Labor markets in depth. '.repeat(25)}Follow the same instructions as the first reflection.` }))
  assert.equal(back.picks.some((p) => p.role === 'series-instructions' && p.nodeId === 'module:m1'), true)

  // No node of its own for the series: the phrase inside an earlier module's description
  const t2 = courseTree()
  t2.nodes = t2.nodes.filter((x) => x.id !== 'assignment:vr1')
  const phrase = selectForAssignment(t2, ref({ title: 'Module 8 Video Reflection', pageText: '' }))
  assert.equal(phrase.picks.some((p) => p.role === 'series-instructions' && p.nodeId === 'module:m1'), true, 'series found through the phrase in Module 1’s description')
}

function fileHandoutCase(): void {
  const sel = selectForAssignment(courseTree(), ref({ title: 'Field Notes Assignment', pageText: 'See attached.' }))
  assert.equal(sel.placement.how, 'title')
  assert.equal(sel.picks[0].nodeId, 'file:field-notes')
  assert.equal(sel.picks[0].role, 'instructions')
  assert.equal(sel.picks[0].part, 'content')
  // The handout found when the checklist item is a separate upload folder
  const t = courseTree()
  t.nodes.push(n({ id: 'assignment:fn-up', kind: 'assignment', title: 'Field Notes Upload Folder', order: 9, readable: false, description: 'Upload here.' }))
  const sel2 = selectForAssignment(t, ref({ title: 'Field Notes Upload Folder', url: `${ORIGIN}/x` }))
  assert.equal(sel2.placement.nodeId, 'assignment:fn-up')
  assert.ok(sel2.picks.some((p) => p.role === 'instructions' && p.nodeId === 'file:field-notes'), 'handout with the same core title is the instructions')
}

function unitNamingCase(): void {
  assert.deepEqual(namedUnitsIn('Use the readings from Weeks 3, 5 and 9.').map((u) => `${u.label} ${u.n}`), ['week 3', 'week 5', 'week 9'])
  assert.deepEqual(namedUnitsIn('Modules 2–4 and Chapter 7').map((u) => `${u.label} ${u.n}`), ['module 2', 'module 3', 'module 4', 'chapter 7'])
  assert.deepEqual(namedUnitsIn('Week 3 and Week 5; Ch. 11').map((u) => `${u.label} ${u.n}`), ['week 3', 'week 5', 'chapter 11'])
  assert.deepEqual(namedUnitsIn('Module 2 and Topic 4').map((u) => `${u.label} ${u.n}`), ['module 2', 'topic 4'], '"Topic" is not a range word')
  assert.deepEqual(namedUnitsIn('Week 3 to Week 5').map((u) => `${u.label} ${u.n}`), ['week 3', 'week 4', 'week 5'])

  const t = courseTree()
  t.nodes.push(n({ id: 'assignment:final', kind: 'assignment', title: 'Final Project', order: 10, readable: false, description: 'Build your final project on the readings from Weeks 3, 5 and 9 and the Week 12 review.' }))
  const sel = selectForAssignment(t, ref({ title: 'Final Project', pageText: 'Final project page.' }))
  const named = sel.picks.filter((p) => p.role === 'named').map((p) => p.nodeId)
  assert.deepEqual(named, ['file:w3a', 'file:w5a', 'file:w9a'], 'files of the named weeks, never the hidden one')
  assert.ok(sel.picks.find((p) => p.nodeId === 'file:w5a')!.reason.includes('Week 5'))
}

function authorYearCase(): void {
  const refs = authorYearRefsIn('Compare Okafor (2019) with Lindqvist and Moreau 2021. Due December 2025, Fall 2025 term (UN 2015).')
  assert.deepEqual(refs.map((r) => `${r.surnames.join('+')} ${r.year}`), ['Okafor 2019', 'Lindqvist+Moreau 2021'])
  const sel = selectForAssignment(courseTree(), ref({ title: 'Wage Essay', pageText: 'Compare Okafor (2019) with Lindqvist and Moreau 2021 in 800 words.' }))
  const named = sel.picks.filter((p) => p.role === 'named').map((p) => p.nodeId)
  assert.deepEqual(named, ['file:okafor19', 'file:lindqvist'], 'surname + year; a title with another year is not picked')
  // Title naming (two significant words, unit prefix and extension ignored)
  const sel2 = selectForAssignment(courseTree(), ref({ title: 'Short Response', pageText: 'Read the supply curves reading and the Labor Supply Notes before you write.' }))
  assert.deepEqual(sel2.picks.filter((p) => p.role === 'named').map((p) => p.nodeId), ['file:w3a', 'file:m8a'])

  // A reading listed as "Title - Author (25 pp)" or "“Title” by Author" and called by its title alone.
  // Measured fault: a real final project named a reading by its title in quotes; the course lists it
  // with the author and a page count after it, so it was never picked and the deck cited it blind.
  assert.deepEqual(titleCores('Tidal Ledger Accounts - Quillfeather (25 pp)').sort(), ['Quillfeather', 'Tidal Ledger Accounts', 'Tidal Ledger Accounts - Quillfeather'])
  assert.deepEqual(titleCores('“Harbour Wage Records” by Okafor').sort(), ['Harbour Wage Records', 'Okafor'])
  assert.deepEqual(titleCores('Okafor: Wage Floors in Port Towns').sort(), ['Okafor', 'Wage Floors in Port Towns'])
  assert.deepEqual(titleCores('Supply Curves Reading'), [], 'a plain title has no parts')
  const lib = courseTree()
  lib.nodes.push(
    n({ id: 'file:ledger', parentId: 'module:refs', kind: 'file', title: 'Tidal Ledger Accounts - Quillfeather (25 pp)', order: 4 }),
    n({ id: 'file:ledger-copy', parentId: 'module:w3', kind: 'file', title: '"Tidal Ledger Accounts" by Quillfeather', order: 4 }),
    n({ id: 'file:slides-w9', parentId: 'module:w9', kind: 'file', title: 'Lecture Slides - Policy Tools', order: 4 }),
    n({ id: 'file:wages-okafor', parentId: 'module:refs', kind: 'file', title: 'Port Wages - Okafor', order: 5 })
  )
  const sel3 = selectForAssignment(lib, ref({ title: 'Final Presentation', pageText: 'Step 7: carry out a “Tidal Ledger Accounts” analysis of your proposal. Compare the policy tools and discuss port wages.' }))
  assert.deepEqual(
    sel3.picks.filter((p) => p.role === 'named').map((p) => p.nodeId).sort(),
    ['file:ledger', 'file:ledger-copy'],
    'both listings of the named work; a two-word part ("Policy Tools", "Port Wages") names nothing'
  )
}

function rubricCase(): void {
  const sel = selectForAssignment(courseTree(), ref({ title: 'Research Paper', pageText: 'Write a research paper.' }))
  assert.deepEqual(sel.picks.filter((p) => p.role === 'rubric').map((p) => p.nodeId), ['file:paper-rubric'], 'course-level rubric sharing title words')
  const other = selectForAssignment(courseTree(), ref({ title: 'Lab Report', pageText: 'Write it.' }))
  assert.equal(other.picks.some((p) => p.role === 'rubric'), false)
}

function outsideLinksCase(): void {
  const t = courseTree()
  const vr8 = t.nodes.find((x) => x.id === 'assignment:vr8')!
  vr8.descriptionLinks = [{ text: 'Shared prompt', href: 'https://docs.google.com/document/d/abc/edit' }]
  vr8.description = 'See the shared prompt.'
  const pageLinks = [
    { text: 'Sign in', href: 'https://login.example.org/signin' },
    { text: 'Privacy', href: 'https://www.example.org/privacy' },
    { text: 'Follow us', href: 'https://www.facebook.com/example' },
    { text: 'Get the app', href: 'https://apps.apple.com/app/x' },
    { text: 'Course home', href: `${ORIGIN}/course/501/home` },
    { text: 'Mail', href: 'mailto:prof@example.edu' },
    ...Array.from({ length: 10 }, (_, i) => ({ text: `Article ${i}`, href: `https://journal${i}.example.org/a?id=${i}` })),
    { text: 'Again the board', href: 'https://board.example.org/b/labor-q' },
    // What the page's own frame links to (its footer, the editor's status line) is not material
    { text: 'Built with EditKit', href: 'https://www.editkit.example.com/built-with', chrome: true }
  ]
  const sel = selectForAssignment(t, ref({ title: 'Module 8 Video Reflection', url: `${ORIGIN}/dropbox/view?db=18&ou=501`, pageText: 'Post.', pageLinks }))
  const hrefs = sel.outsideLinks.map((l) => l.href)
  assert.ok(!hrefs.some((h) => h.includes('editkit')), 'a link in the page chrome is never an outside source')
  // Search results are a list of other pages, not material
  assert.equal(isOutsideMaterialLink({ text: 'Search for wage data', href: 'https://www.find.example.com/search?q=wages+by+state' }, COURSE_URL), false)
  assert.equal(isOutsideMaterialLink({ text: 'Videos', href: 'https://video.example.com/results?search_query=labor' }, COURSE_URL), false)
  assert.equal(isOutsideMaterialLink({ text: 'Research', href: 'https://journal.example.org/research/search-costs' }, COURSE_URL), true, 'an article about search is material')
  // One page read twice (counters and times differ) is told from two pages
  const boardA = Array.from({ length: 20 }, (_, i) => `Question ${i}: explain how wages respond to demand in case ${i}.`).join('\n')
  assert.equal(isSamePageText(`${boardA}\n3 minutes ago\nThis post has 2 comments`, `${boardA}\n4 minutes ago\nThis post has 3 comments`), true)
  assert.equal(isSamePageText(boardA, boardA.replace(/wages/g, 'prices').replace(/demand/g, 'supply')), false)
  assert.equal(isSamePageText('short', 'short'), false, 'too little text to tell')
  // The portal's own wrapper page around an outside address is that address
  assert.equal(carriedOutsideAddress(`${ORIGIN}/lp/externalUrls/show?url=${encodeURIComponent('https://board.example.org/embed/abc')}&h=400`, COURSE_URL), 'https://board.example.org/embed/abc')
  assert.equal(carriedOutsideAddress(`${ORIGIN}/login?target=${encodeURIComponent(`${ORIGIN}/course/501/home`)}`, COURSE_URL), `${ORIGIN}/login?target=${encodeURIComponent(`${ORIGIN}/course/501/home`)}`, 'an address on the same site is not unwrapped')
  assert.equal(carriedOutsideAddress('https://share.example.com/post?url=https%3A%2F%2Fboard.example.org%2Fx', COURSE_URL), 'https://share.example.com/post?url=https%3A%2F%2Fboard.example.org%2Fx', 'only the portal’s own wrappers')
  const wrapped = selectForAssignment(
    t,
    ref({ title: 'Module 8 Video Reflection', url: `${ORIGIN}/dropbox/view?db=18&ou=501`, pageText: 'Post.', pageLinks: [{ text: '', href: `${ORIGIN}/lp/externalUrls/show?url=${encodeURIComponent('https://wall.example.net/embed/q1')}` }] })
  )
  assert.ok(wrapped.outsideLinks.some((l) => l.href === 'https://wall.example.net/embed/q1'), 'an embedded board behind the portal’s wrapper is found')
  assert.equal(hrefs.length, 13, 'all are listed (up to MAX_OUTSIDE_LINK_CANDIDATES); the reader opens at most MAX_OUTSIDE_LINKS of them')
  assert.equal(hrefs[0], 'https://docs.google.com/document/d/abc/edit', 'own description first')
  assert.equal(hrefs[1], 'https://board.example.org/b/labor-q', 'then the unit description')
  assert.equal(hrefs[2], 'https://data.example.gov/labor', 'then link nodes in the module')
  assert.equal(sel.outsideLinks[0].fromNodeId, 'assignment:vr8')
  assert.equal(sel.outsideLinks[1].fromNodeId, 'module:m8')
  assert.equal(sel.outsideLinks[3].fromNodeId, ASSIGNMENT_PAGE_ID)
  assert.ok(!hrefs.some((h) => /login|privacy|facebook|apple|lms\.example|mailto/.test(h)), 'service, social, store, same-site and non-http links are filtered')
  assert.equal(new Set(hrefs).size, hrefs.length, 'no address twice')
  assert.equal(isOutsideMaterialLink({ text: 'Doc', href: `${ORIGIN}/x` }, COURSE_URL), false)
  assert.equal(isOutsideMaterialLink({ text: 'Help', href: 'https://help.example.com/article/1' }, COURSE_URL), false)
  assert.equal(isOutsideMaterialLink({ text: 'Study', href: 'https://research.example.org/authors/okafor' }, COURSE_URL), true)
}

// ── Store ─────────────────────────────────────────────────────────────────────────────────────

function doc(text: string, extra: Partial<DocumentText> = {}): DocumentText {
  return { text, quality: 'text', kind: 'pdf', byteLength: text.length, ...extra }
}

function storeCases(dir: string): void {
  const store = new CourseModel(dir).tree
  const courseDir = join(dir, 'course-model', courseKeyOf(COURSE))
  assert.equal(store.loadTree(COURSE), null)
  const t = courseTree()
  assert.equal(store.saveTree(t), true)
  assert.deepEqual(store.loadTree(COURSE), t, 'tree round trip')
  assert.ok(existsSync(join(courseDir, 'tree.json')), 'saved inside the Course Model folder, under the course key')
  assert.equal(courseKeyOf('ECON 101: Principles!'), 'econ-101-principles')
  store.saveItem(COURSE, { nodeId: 'file:w3a', doc: doc('Supply text.') })
  assert.equal(store.loadItem(COURSE, 'file:w3a')?.doc.text, 'Supply text.', 'item round trip')
  assert.equal(store.loadItem(COURSE, 'file:w5a'), null)
  // Damaged files are "not saved"
  const itemsDir = join(courseDir, 'items')
  const [itemFile] = readdirSync(itemsDir)
  writeFileSync(join(itemsDir, itemFile), '{"nodeId": "file:w3a", "doc": ', 'utf8')
  assert.equal(store.loadItem(COURSE, 'file:w3a'), null, 'damaged item → null, never a throw')
  writeFileSync(join(courseDir, 'tree.json'), 'not json', 'utf8')
  assert.equal(store.loadTree(COURSE), null, 'damaged tree → null')
  writeFileSync(join(courseDir, 'tree.json'), JSON.stringify({ version: 2, nodes: [] }), 'utf8')
  assert.equal(store.loadTree(COURSE), null, 'foreign shape → null')
  // A tree from a newer read drops items saved under the older one; the same read keeps them
  store.saveTree(t)
  store.saveItem(COURSE, { nodeId: 'file:w3a', doc: doc('Supply text.') })
  store.saveTree(t)
  assert.ok(store.loadItem(COURSE, 'file:w3a'), 'same tree saved again keeps items')
  store.saveTree(courseTree(T0 + 1000))
  assert.equal(store.loadItem(COURSE, 'file:w3a'), null, 'items of an older tree are not reused')
  assert.equal(readdirSync(courseDir).some((f) => f.endsWith('.tmp')), false, 'no temp files left')
  store.clearReads(COURSE)
  assert.equal(store.loadTree(COURSE), null)
}

// ── gatherCourseFirstContext ─────────────────────────────────────────────────────────────────

interface FakeCalls {
  list: number
  read: string[]
}

function fakeSource(opts: { tree: () => CourseTree | null; docs: Record<string, DocumentText | null>; serves?: boolean; calls: FakeCalls }): CourseSource {
  return {
    id: 'fake',
    canServe: (u) => (opts.serves ?? true) && u.startsWith(ORIGIN),
    listCourse: async () => {
      opts.calls.list++
      return opts.tree()
    },
    readItem: async (_t, node) => {
      opts.calls.read.push(node.id)
      const d = opts.docs[node.id]
      return d ? { nodeId: node.id, doc: d } : null
    }
  }
}

function ctx(logs: string[]): CourseSourceContext {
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

const PARA = (label: string, k: number): string => `${label} paragraph ${k}. ${'Wages respond to supply and demand in the labor market. '.repeat(4)}`

async function gatherCases(dir: string): Promise<void> {
  const course = { name: COURSE, courseUrl: COURSE_URL }
  const vr8: AssignmentRef = ref({ title: 'Module 8 Video Reflection', url: `${ORIGIN}/dropbox/view?db=18&ou=501&isprv=0`, pageText: 'Submit your reflection here.' })
  const docs: Record<string, DocumentText | null> = {
    // A real teaching document (over COURSE_THIN_MATERIAL_CHARS): the module is a teaching unit
    'file:m8a': doc(`Labor supply notes. Workers choose hours by comparing wages with leisure. ${'A higher wage makes an hour of leisure cost more and makes a worker richer at once. '.repeat(20)}`),
    'file:m8-sub-a': doc('', { quality: 'scanned', imagePages: 3 }),
    'file:syllabus': doc('Syllabus. Video reflections must be 3-5 minutes and cite one course concept.')
  }

  // No serving connector → null
  {
    const calls: FakeCalls = { list: 0, read: [] }
    const store = new CourseModel(join(dir, 'a')).tree
    const r = await gatherCourseFirstContext({ course, assignment: vr8, sources: [fakeSource({ tree: courseTree, docs, serves: false, calls })], ctx: ctx([]), store })
    assert.equal(r, null)
    assert.equal(calls.list, 0)
    // Serves, but the tree cannot be read and none is saved → null
    const r2 = await gatherCourseFirstContext({ course, assignment: vr8, sources: [fakeSource({ tree: () => null, docs, calls })], ctx: ctx([]), store })
    assert.equal(r2, null)
    // A connector that throws never makes this throw
    const throwing: CourseSource = { id: 'boom', canServe: () => { throw new Error('x') }, listCourse: async () => null, readItem: async () => null }
    assert.equal(await gatherCourseFirstContext({ course, assignment: vr8, sources: [throwing], ctx: ctx([]), store }), null)
  }

  // The thin weekly reflection, end to end
  const store = new CourseModel(join(dir, 'b')).tree
  const calls: FakeCalls = { list: 0, read: [] }
  const logs: string[] = []
  let readOutsideCalls = 0
  const now = T0 + 60_000
  const r = await gatherCourseFirstContext({
    course,
    assignment: vr8,
    sources: [fakeSource({ tree: courseTree, docs, calls })],
    ctx: ctx(logs),
    store,
    now: () => now,
    readOutside: async (link) => {
      readOutsideCalls++
      return link.href.includes('board.example.org') ? null : { title: 'Labor statistics', text: 'Unemployment was 4 percent in the invented series.', how: 'text' }
    }
  })
  assert.ok(r, 'a result')
  assert.equal(calls.list, 1)
  assert.equal(r.placement.how, 'address')
  assert.equal(r.fetchedCount, 3, 'three items fetched now (the scanned one counts: it was fetched)')
  assert.deepEqual(
    r.packed.map((s) => `${s.role}|${s.sourceKind}|${s.title}`),
    [
      'unit-instructions|instructions|Module 8: Labor Markets (module description)',
      'series-instructions|instructions|Module 1: Introduction (module description)',
      'unit-material|reading|Labor Supply Notes',
      'outside|reading|Labor statistics',
      'syllabus|syllabus|Course Syllabus'
    ].sort((a, b) => order(a) - order(b))
  )
  assert.ok(r.left.some((l) => l.title === 'Minimum Wage Case' && /scanned/.test(l.why)), 'scanned without text → left')
  assert.ok(r.left.some((l) => l.role === 'outside' && l.title === 'Class board'), 'unread board → left')
  assert.equal(readOutsideCalls, 2)
  assert.equal(r.missingQuestion, undefined, 'an outside page was read: not confident the question is missing')
  assert.deepEqual(r.sources, r.packed.map((s) => ({ title: s.title, sourceKind: s.sourceKind })))
  // Logs: plain, no addresses with query strings, no long body text
  assert.ok(logs.some((l) => /placed by address/.test(l)))
  assert.ok(!logs.some((l) => /\?db=|https?:\/\//.test(l)), 'no addresses in the log')
  assert.ok(!logs.some((l) => l.includes(LONG_SERIES_INSTRUCTIONS.slice(0, 80))), 'no long body text in the log')

  // The block parses with the eval's package reader: titles and whole bodies come back
  const blocks = parsePackageBlocks(`<reference_context>\nCourse: X\n${r.block}\n</reference_context>`)
  const material = blocks.filter((b) => b.kind === 'material')
  assert.equal(material.length, 1)
  assert.equal(material[0].title, COURSE)
  const srcs = splitMaterialSources(material[0].text)
  assert.deepEqual(srcs.map((s) => s.title), r.packed.map((s) => s.title))
  assert.equal(srcs.find((s) => s.title.startsWith('Module 1'))!.text, LONG_SERIES_INSTRUCTIONS, 'whole body, not cut')
  assert.equal(srcs.find((s) => s.title === 'Course Syllabus')!.kind, 'syllabus')

  // Second call: fresh saved tree used (no list), saved items reused (no reads)
  calls.read = []
  const r2 = await gatherCourseFirstContext({ course, assignment: vr8, sources: [fakeSource({ tree: courseTree, docs, calls })], ctx: ctx([]), store, now: () => now + 1000 })
  assert.equal(calls.list, 1, 'saved tree younger than the max age is used')
  assert.deepEqual(calls.read, [], 'saved items reused, including the unreadable one')
  assert.equal(r2!.fetchedCount, 0)
  assert.deepEqual(r2!.missingQuestion, { where: 'a post board linked from the module' }, 'no outside page read: the question on the board is missing')
  assert.ok(r2!.left.some((l) => l.role === 'outside' && /not read/.test(l.why)))

  // Stale tree → read again; read fails → the older tree is used and logged
  const staleNow = T0 + COURSE_TREE_MAX_AGE_MS + 1
  const refreshed = await gatherCourseFirstContext({ course, assignment: vr8, sources: [fakeSource({ tree: () => courseTree(staleNow), docs, calls })], ctx: ctx([]), store, now: () => staleNow })
  assert.equal(calls.list, 2, 'stale tree read again')
  assert.equal(store.loadTree(COURSE)!.readAt, staleNow, 'the new tree is saved')
  assert.ok(refreshed!.fetchedCount > 0, 'items are fetched again under the new tree')
  const fbLogs: string[] = []
  const later = staleNow + COURSE_TREE_MAX_AGE_MS + 1
  const fallback = await gatherCourseFirstContext({ course, assignment: vr8, sources: [fakeSource({ tree: () => null, docs, calls })], ctx: ctx(fbLogs), store, now: () => later })
  assert.equal(calls.list, 3)
  assert.ok(fallback && fallback.packed.length > 0, 'older tree used when the read fails')
  assert.ok(fbLogs.some((l) => /saved one/.test(l)))
}

/** Expected packing rank of a "role|kind|title" line (instruction roles, boards, named, readings, unit, syllabus). */
function order(line: string): number {
  const [role, kind] = line.split('|')
  const rank: Record<string, number> = { instructions: 0, 'unit-instructions': 1, 'series-instructions': 2, rubric: 3, named: 5, 'unit-material': 7, syllabus: 4.5 }
  return role === 'outside' ? (kind === 'board' ? 4 : 6) : rank[role]
}

async function qualityAndBudgetCases(dir: string): Promise<void> {
  const course = { name: 'BIOL 200 Invented', courseUrl: COURSE_URL }
  const instructions = `Lab report instructions. ${'Describe the method and the result in full sentences. '.repeat(20)}`
  // ~900 characters a page, 12 pages: larger than what a 6,000-character budget leaves
  const pages = Array.from({ length: 12 }, (_, i) => `${pageMark(i + 1)}\n${PARA(`Page ${i + 1}`, i).repeat(4)}`).join('\n')
  const tree: CourseTree = {
    version: 1,
    sourceId: 'fake',
    courseName: course.name,
    courseUrl: COURSE_URL,
    readAt: T0,
    nodes: [
      n({ id: 'module:w2', kind: 'module', title: 'Week 2: Cells' }),
      n({ id: 'assignment:lab', parentId: 'module:w2', kind: 'assignment', title: 'Week 2 Lab Report', readable: false, description: instructions }),
      n({ id: 'file:rubric', parentId: 'module:w2', kind: 'file', title: 'Lab Report Rubric', order: 1 }),
      n({ id: 'file:viewer', parentId: 'module:w2', kind: 'file', title: 'Cell Diagram', order: 2 }),
      n({ id: 'file:video', parentId: 'module:w2', kind: 'file', title: 'Microscope Video', order: 3 }),
      n({ id: 'file:broken', parentId: 'module:w2', kind: 'file', title: 'Old Handout', order: 4 }),
      n({ id: 'file:missing', parentId: 'module:w2', kind: 'file', title: 'Moved File', order: 5 }),
      n({ id: 'file:big', parentId: 'module:w2', kind: 'file', title: 'Cell Biology Textbook Chapter', order: 6 }),
      n({ id: 'file:dup', parentId: 'module:w2', kind: 'file', title: 'Rubric Copy Notes', order: 7 }),
      n({ id: 'file:after', parentId: 'module:w2', kind: 'file', title: 'Membranes Reading', order: 8 }),
      n({ id: 'file:syl', kind: 'file', title: 'Syllabus', order: 1 })
    ]
  }
  const rubricText = 'Rubric. Method 10 points. Result 10 points. Discussion 10 points.'
  const docs: Record<string, DocumentText | null> = {
    'file:rubric': doc(rubricText),
    'file:viewer': doc('PDF.js viewer Thumbnails Document Outline Attachments Layers Highlight all Match case'),
    'file:video': { text: '', quality: 'media', kind: 'unknown', byteLength: 1000 },
    'file:broken': { text: '', quality: 'unreadable', kind: 'pdf', byteLength: 1000 },
    'file:missing': null,
    'file:big': doc(pages, { pages: 12 }),
    'file:dup': doc(rubricText),
    'file:after': doc('Membranes are lipid bilayers.'),
    'file:syl': doc('Syllabus: labs are due Fridays.')
  }
  const assignment = ref({ title: 'Week 2 Lab Report', url: `${ORIGIN}/nowhere`, pageText: '' })
  const calls: FakeCalls = { list: 0, read: [] }
  const run = (budget: number, sub: string): ReturnType<typeof gatherCourseFirstContext> =>
    gatherCourseFirstContext({ course, assignment, sources: [fakeSource({ tree: () => tree, docs, calls })], ctx: ctx([]), store: new CourseModel(join(dir, sub)).tree, now: () => T0, budgetChars: budget })

  // Big budget: everything whole; quality gate sends bad sources to `left`
  const roomy = (await run(1_000_000, 'q1'))!
  assert.ok(roomy.packed.every((s) => s.whole))
  const leftWhy = Object.fromEntries(roomy.left.map((l) => [l.title, l.why]))
  assert.match(leftWhy['Cell Diagram'], /viewer/)
  assert.match(leftWhy['Microscope Video'], /audio, video/)
  assert.match(leftWhy['Old Handout'], /no readable text/)
  assert.match(leftWhy['Moved File'], /could not be fetched/)
  assert.equal(roomy.packed.some((s) => s.title === 'Rubric Copy Notes'), false, 'identical text not repeated')
  // The syllabus (a bounded rules document) goes before the unit's readings, which can be any size
  assert.deepEqual(roomy.packed.map((s) => s.role), ['instructions', 'rubric', 'syllabus', 'unit-material', 'unit-material'])
  assert.equal(roomy.packed[0].title, 'Week 2 Lab Report')

  // Tight budget: instructions, rubric and syllabus whole; the unit's two readings share what is
  // left — the short one whole, the textbook chapter spread with its note
  const budget = 6_000
  const tight = (await run(budget, 'q2'))!
  assert.ok(tight.block.length <= budget, `block within budget (${tight.block.length})`)
  assert.deepEqual(tight.packed.map((s) => [s.title, s.whole]), [
    ['Week 2 Lab Report', true],
    ['Lab Report Rubric', true],
    ['Syllabus', true],
    ['Cell Biology Textbook Chapter', false],
    ['Membranes Reading', true]
  ])
  assert.equal(tight.left.some((l) => l.why === 'over the size budget'), false)
  assert.equal(tight.left.some((l) => l.title === 'Syllabus'), false, 'a large reading does not push the syllabus out')
  const srcs = splitMaterialSources(parsePackageBlocks(tight.block)[0].text)
  const chapter = srcs.find((s) => s.title === 'Cell Biology Textbook Chapter')!.text
  assert.match(chapter, /^\[\[page 1\]\]/, 'starts with the first page')
  assert.match(chapter, /\[\[page 12\]\]/, 'holds the last page')
  assert.match(chapter, /\[\[page [5-8]\]\]/, 'holds a middle page')
  assert.match(chapter, /\[Extract: [\d,]+ of [\d,]+ characters of this document were left out/, 'says how much was left out')
  assert.equal(srcs.find((s) => s.title === 'Week 2 Lab Report')!.text, instructions.trim(), 'instructions whole')

  // Too little left for a spread: the source and every later one go to `left`
  const instrCost = instructions.length + rubricText.length + 300
  const small = (await run(instrCost + COURSE_PACKAGE_MIN_SOURCE_CHARS - 500, 'q3'))!
  assert.deepEqual(small.packed.map((s) => s.title), ['Week 2 Lab Report', 'Lab Report Rubric', 'Syllabus'])
  assert.ok(['Cell Biology Textbook Chapter', 'Membranes Reading'].every((t) => small.left.some((l) => l.title === t && l.why === 'over the size budget')))

  // Several large readings of one unit share the room: a part of each, none left out, none whole
  const chapterOf = (name: string): string => Array.from({ length: 10 }, (_, i) => `${pageMark(i + 1)}\n${PARA(`${name} page ${i + 1}`, i).repeat(4)}`).join('\n')
  const shareTree: CourseTree = {
    ...tree,
    nodes: [
      n({ id: 'module:w2', kind: 'module', title: 'Week 2: Cells' }),
      n({ id: 'assignment:lab', parentId: 'module:w2', kind: 'assignment', title: 'Week 2 Lab Report', readable: false, description: instructions }),
      n({ id: 'file:c1', parentId: 'module:w2', kind: 'file', title: 'Chapter One', order: 1 }),
      n({ id: 'file:c2', parentId: 'module:w2', kind: 'file', title: 'Chapter Two', order: 2 }),
      n({ id: 'file:c3', parentId: 'module:w2', kind: 'file', title: 'Chapter Three', order: 3 }),
      n({ id: 'file:note', parentId: 'module:w2', kind: 'file', title: 'Reading Note', order: 4 })
    ]
  }
  const shareDocs: Record<string, DocumentText | null> = {
    'file:c1': doc(chapterOf('One'), { pages: 10 }),
    'file:c2': doc(chapterOf('Two'), { pages: 10 }),
    'file:c3': doc(chapterOf('Three'), { pages: 10 }),
    'file:note': doc('Read all three chapters before the lab.')
  }
  const shareRun = (budgetChars: number, sub: string): ReturnType<typeof gatherCourseFirstContext> =>
    gatherCourseFirstContext({ course, assignment, sources: [fakeSource({ tree: () => shareTree, docs: shareDocs, calls })], ctx: ctx([]), store: new CourseModel(join(dir, sub)).tree, now: () => T0, budgetChars })
  const oneChapter = shareDocs['file:c1']!.text.length
  const shared = (await shareRun(instructions.length + Math.round(oneChapter * 1.8), 'q5'))!
  assert.deepEqual(shared.packed.map((s) => [s.title, s.whole]), [
    ['Week 2 Lab Report', true],
    ['Chapter One', false],
    ['Chapter Two', false],
    ['Chapter Three', false],
    ['Reading Note', true]
  ])
  const parts = shared.packed.filter((s) => !s.whole).map((s) => s.chars)
  assert.ok(Math.max(...parts) - Math.min(...parts) < oneChapter * 0.15, `the chapters get like shares (${parts.join(', ')})`)
  assert.equal(shared.left.length, 0)
  assert.ok(shared.block.length <= instructions.length + Math.round(oneChapter * 1.8))
  for (const name of ['One', 'Two', 'Three']) {
    assert.ok(shared.block.includes(`${name} page 1 paragraph`), `chapter ${name} starts in the package`)
    assert.ok(shared.block.includes(`${name} page 10 paragraph`), `chapter ${name} ends in the package`)
  }
  // Too little for a useful piece of each: the last chapter is dropped, the others share
  const two = (await shareRun(instructions.length + COURSE_PACKAGE_MIN_SOURCE_CHARS * 2 + 700, 'q6'))!
  assert.deepEqual(two.packed.map((s) => s.title), ['Week 2 Lab Report', 'Chapter One', 'Chapter Two'])
  assert.ok(['Chapter Three', 'Reading Note'].every((t) => two.left.some((l) => l.title === t && l.why === 'over the size budget')))
  assert.deepEqual(fairShares([10, 500, 500], 400), [10, 195, 195])
  assert.deepEqual(fairShares([300, 100], 1000), [300, 100])
  assert.deepEqual(fairShares([50, 50], 0), [0, 0])

  // Instruction roles go first whatever their size: a large rubric is still packed before material
  const bigRubric = (await gatherCourseFirstContext({
    course,
    assignment,
    sources: [fakeSource({ tree: () => tree, docs: { ...docs, 'file:rubric': doc(`Rubric. ${'Criterion with points. '.repeat(400)}`) }, calls })],
    ctx: ctx([]),
    store: new CourseModel(join(dir, 'q4')).tree,
    now: () => T0,
    budgetChars: 14_000
  }))!
  assert.deepEqual(bigRubric.packed.slice(0, 2).map((s) => [s.role, s.whole]), [['instructions', true], ['rubric', true]])

  // Empty selection → empty block
  const emptyTree: CourseTree = { ...tree, nodes: [n({ id: 'module:x', kind: 'module', title: 'Week 1' })] }
  const empty = (await gatherCourseFirstContext({ course: { ...course, name: 'Empty Course' }, assignment: ref({ title: 'Nothing Here' }), sources: [fakeSource({ tree: () => emptyTree, docs: {}, calls })], ctx: ctx([]), store: new CourseModel(join(dir, 'q5')).tree, now: () => T0 }))!
  assert.equal(empty.block, '')
  assert.deepEqual(empty.sources, [])
}

function spreadCase(): void {
  const text = Array.from({ length: 30 }, (_, i) => PARA('P', i)).join('\n\n')
  const ex = spreadExtract(text, 2500)
  assert.ok(ex.body.length <= 2500)
  assert.match(ex.body, /^P paragraph 0\./)
  assert.match(ex.body, /P paragraph 29\./)
  assert.match(ex.body, /P paragraph 1[3-6]\./)
  assert.match(ex.body, /whole passages from its start, middle and end\.\]$/)
  // One giant paragraph is still given in pieces, never empty
  const one = spreadExtract('word '.repeat(5000), 3000)
  assert.ok(one.includedChars > 1000 && one.body.length <= 3000)
}

function missingQuestionCases(): void {
  const yes = [
    { t: 'Answer the question posted on the class board in a 3-minute video.', o: ['unit'] as const, w: 'a post board linked from the module' },
    { t: 'Record a video that responds to your assigned question.', o: [] as const, w: 'the question assigned to you, which is not in the course material' },
    { t: 'Click the link above to find this week’s discussion question, then reply in 200 words.', o: ['assignment'] as const, w: 'a page linked from the assignment' }
  ]
  for (const c of yes) {
    assert.deepEqual(detectMissingQuestion({ instructionsText: c.t, linkOrigins: [...c.o], outsideReadOk: false }), { where: c.w }, c.t)
  }
  const no: Array<{ t: string; read?: boolean }> = [
    { t: 'Answer the question posted on the class board.', read: true },
    { t: 'Answer the question below. How do minimum wages change employment in a competitive market?' },
    { t: 'Prompt: Describe how a rise in wages changes the hours a worker chooses to supply.' },
    { t: 'Write a 500-word essay on labor markets. Questions? Email me.' },
    { t: 'Questions posted in the forum are answered within a day. Write your essay on wages.' }
  ]
  for (const c of no) {
    assert.equal(detectMissingQuestion({ instructionsText: c.t, linkOrigins: ['unit'], outsideReadOk: Boolean(c.read) }), undefined, c.t)
  }
  assert.equal(instructionsHoldQuestion('Any questions? Let me know.'), false)
  assert.equal(instructionsHoldQuestion('Why do firms hire fewer workers when wages rise?'), true)
}

/** What the first whole-set run with the course-first lookup exposed (2026-12-11). */
function runFlowCases(): void {
  const t = courseTree()
  // The run has moved to an outside tool in its own tab: the checklist's own address still places it
  const moved = selectForAssignment(
    t,
    ref({ title: 'Something else entirely', url: 'https://board.example.com/embed/abc123', altUrls: [`${ORIGIN}/dropbox/view?ou=501&db=18`] })
  )
  assert.deepEqual(moved.placement, { nodeId: 'assignment:vr8', moduleId: 'module:m8', how: 'address' }, 'the listed address places an item whose tab moved on')
  // "Mod 8" is "Module 8"
  const abbreviated = selectForAssignment(t, ref({ title: 'Mod 8 Quiz' }))
  assert.deepEqual(abbreviated.placement, { nodeId: null, moduleId: 'module:m8', how: 'number' }, 'the short form of "module" names the same unit')

  // A page with nothing to act on whose text is the course menu: the item's own title decides
  const menuPage = (title: string, text: string) =>
    ({
      target: { appName: 't', engine: 'chromium', windowId: '1', tabId: '1', url: `${ORIGIN}/x`, title },
      url: `${ORIGIN}/x`,
      title,
      documentText: text,
      fields: [],
      figures: [],
      totalControlsOnPage: 0,
      alreadyAnsweredCount: 0,
      stepSubmitGroups: []
    }) as unknown as Parameters<typeof detectDeliverablePage>[0]
  const menu = 'Course Home Content SYLLABUS REFLECTION PAPER #1 FINAL PRESENTATION SLIDES Video Assignment Grades Classlist'
  const alone = detectDeliverablePage(menuPage('Module 4 Video Reflection', menu), { titleHint: 'Module 4 Video Reflection & Reply' })
  assert.equal(alone.isDeliverablePage, true, 'the menu naming a paper and slides does not hide a recording named by the title')
  assert.equal(alone.kind, 'video-script')
  const hinted = detectDeliverablePage(menuPage('Module 4', menu), {
    titleHint: 'Module 4 Reflection',
    instructionsHint: 'Record a video of two to three minutes responding to the question on the board.'
  })
  assert.equal(hinted.kind, 'video-script', "the course's own instructions name the recording")
  const both = detectDeliverablePage(menuPage('Module 4', menu), {
    titleHint: 'Module 4 Video Reflection',
    instructionsHint: 'Record your video and also hand in a two-page essay.'
  })
  assert.notEqual(both.kind, 'video-script', 'instructions that also ask for a paper keep the paper')
  const written = detectDeliverablePage(menuPage('Module 7', menu), { titleHint: 'Module 7 Video Reflection & Reply (written replies)' })
  assert.equal(written.isDeliverablePage, false, 'a title that names written work stays a writing task')
  // A paper named by the title, nothing on the page to act on, instructions held by the course
  const paperTitle = 'End of term short paper assignment'
  assert.equal(detectDeliverablePage(menuPage(paperTitle, menu), { titleHint: paperTitle }).isDeliverablePage, false, 'without the course instructions the page alone decides nothing')
  const titled = detectDeliverablePage(menuPage(paperTitle, menu), { titleHint: paperTitle, instructionsHint: 'Four to five pages on one theme of the course.' })
  assert.equal(titled.isDeliverablePage, true, 'a paper named by the title with instructions from the course is prepared')
  assert.equal(titled.kind, 'paper', "the menu's slides and video tool do not change the kind")
  const plain = detectDeliverablePage(menuPage('Module 4 Reading Notes', menu), { titleHint: 'Module 4 Reading Notes' })
  assert.equal(plain.isDeliverablePage, false, 'a title that names no recording gains nothing from the menu')
}

/** A recording's two files together hold everything written: points in the sheet, words in the script. */
async function recordingSheetCase(): Promise<void> {
  const bp = {
    title: 'Module 4 Reflection',
    subtitle: '',
    kind: 'video-script' as const,
    slides: [
      { heading: 'Opening', bullets: ['zqpoint one alpha', 'zqpoint two beta'], speakerNotes: 'zqspoken words for the opening' },
      { heading: 'Close', bullets: ['zqpoint three gamma'], speakerNotes: 'zqspoken words for the close' }
    ],
    sections: [{ heading: 'Background', paragraphs: ['zqsection paragraph delta'] }],
    citations: [],
    humanStepsRemaining: []
  }
  const sheet = await readDocument(buildDocxBuffer(bp), 'sheet.docx')
  for (const part of ['zqpoint one alpha', 'zqpoint two beta', 'zqpoint three gamma', 'zqsection paragraph delta']) {
    assert.ok(sheet.text.includes(part), `the talking-points sheet holds "${part}"`)
  }
  const script = buildSpeakerScriptMarkdown(bp)
  assert.ok(script.includes('zqspoken words for the opening') && script.includes('zqspoken words for the close'), 'the script holds the spoken words')
  const paper = await readDocument(buildDocxBuffer({ ...bp, kind: 'paper' as const }), 'paper.docx')
  assert.equal(paper.text.includes('zqpoint one alpha'), false, 'a paper stays its sections only')
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// The student's own part of a split (student-share.ts)
// ─────────────────────────────────────────────────────────────────────────────────────────────

/** A portal page as text: menu, account menu with the signed-in name, then the content. */
function portalPage(content: string, name = 'Tovah Quillfeather'): string {
  return ['My Home', 'Course Tools', 'Notifications', name, 'Close', 'Profile', 'My Portfolio', 'Account Settings', 'Log Out', 'Content', content].join('\n')
}

const GROUP_LISTS = [
  'Click on your assigned discussion group to post your video reflection.',
  'GROUP 1: Anouk, Bram, Calla, Dov, Esme B.',
  'GROUP 2 : Farid, Greta, Tovah, Hollis, Ines',
  'GROUP 3: Jory, Kestrel, Lucan, Maeve, Nils'
].join('\n')

function studentShareCases(): void {
  const me = { first: 'Tovah', last: 'Quillfeather' }
  // Who is signed in: several lines near the sign-out control look like names; all are offered
  const ids = identityCandidatesFromPage(portalPage('x'))
  assert.ok(ids.some((i) => i.first === 'Tovah' && i.last === 'Quillfeather'), 'the name beside the sign-out control')
  assert.deepEqual(identityCandidatesFromPage('Welcome\nTovah Quillfeather\nContent'), [], 'no sign-out control → no identity')
  // The account menu's own text (read with its hidden parts): every name-like line is offered
  assert.deepEqual(
    identityCandidatesFromMenu('Tovah Quillfeather\nProfile\nNotifications\nAccount Settings\nLog Out').map((i) => `${i.first} ${i.last}`),
    ['Tovah Quillfeather', 'Account Settings']
  )
  assert.deepEqual(identityCandidatesFromMenu(''), [])

  // Lists of people with their labels, in the shapes instructors write them
  const lists = findPeopleLists(GROUP_LISTS)
  assert.deepEqual(lists.map((l) => l.label), ['GROUP 1', 'GROUP 2', 'GROUP 3'])
  assert.equal(lists[1].items.length, 5)
  const byReading = findPeopleLists(
    '“Rivers of Sand” by Okonjo & Varga – ASSIGNED TO: Anouk B., Bram C., Tovah Q., Dov E.\n“The Tin Harvest” by Lindqvist – ASSIGNED TO: Esme B., Farid G., Greta H., Tovah R.'
  )
  assert.deepEqual(byReading.map((l) => l.label), ['“Rivers of Sand” by Okonjo & Varga', '“The Tin Harvest” by Lindqvist'])
  const above = findPeopleLists('Team Heron\nAnouk Bell, Bram Cole, Calla Dunn\nTeam Wren\nDov Esh, Esme Fry, Farid Gow')
  assert.deepEqual(above.map((l) => l.label), ['Team Heron', 'Team Wren'], 'a list on its own line takes the line above as its label')
  assert.deepEqual(findPeopleLists('Read chapters 1, 2 and 3 before class: supply, demand, and prices.'), [], 'ordinary sentences are not lists of people')

  // How surely an item is the student
  assert.equal(itemStrength('Tovah Quillfeather', me), 3)
  assert.equal(itemStrength('Quillfeather, Tovah'.replace(',', ''), me), 3)
  assert.equal(itemStrength('Tovah Q.', me), 2)
  assert.equal(itemStrength('Tovah', me), 1)
  assert.equal(itemStrength('Tovah R.', me), 0, 'another student with the same first name')
  assert.deepEqual(listsNaming(lists, me), [1])
  assert.deepEqual(listsNaming(byReading, me), [0], 'the last initial tells two students with one first name apart')
  assert.deepEqual(listsNaming(findPeopleLists('GROUP 1: Tovah, Bram, Calla\nGROUP 2: Dov, Tovah, Esme'), me), [], 'a first name alone in two lists decides nothing')

  // Lines written to the student by name
  const board = 'Module 4 (GROUP 2)\nteacher\nGreta: In your own words, what does the author mean by a fair wage?\nteacher\nTovah: Discuss the main points and the evidence presented. Is it compelling?\nTovah Quillfeather\n2 months ago'
  assert.deepEqual(addressedLines(board, me), ['Tovah: Discuss the main points and the evidence presented. Is it compelling?'])
  assert.equal(addressedLines('Tovah Q.: Evaluate the statement on page 12 using the evidence given.', me).length, 1)
  assert.equal(addressedLines('Tovah R.: Evaluate the statement on page 12 using the evidence given.', me).length, 0)
  assert.equal(addressedLines('Tovah: ok', me).length, 0, 'too short to be a question')

  // Labels against source titles
  assert.equal(labelFit('GROUP 2', 'Module 4 (Group 2) - Labor'), 1)
  assert.equal(labelFit('GROUP 2', 'Module 4 (Group 20) - Labor'), 0)
  assert.ok(labelFit('“Rivers of Sand” by Okonjo & Varga', 'Module 10 - "Rivers of Sand" by Okonjo') >= 0.6)
  assert.equal(labelFit('“Rivers of Sand” by Okonjo & Varga', 'Module 10 - "The Tin Harvest" by Lindqvist'), 0)

  // The whole resolution: lists + boards
  const share = resolveStudentShare({
    identities: ids,
    instructions: portalPage(GROUP_LISTS),
    sources: [
      { title: 'Module 4 (GROUP 1) - Labor', text: 'Anouk: What is a fair wage, in your own words and from the reading?', isBoard: true, host: 'board.example.org' },
      { title: 'Module 4 (GROUP 2) - Labor', text: board, isBoard: true, host: 'board.example.org' },
      { title: 'Module 4 (GROUP 3) - Labor', text: 'Jory: Explain the difference between nominal and real wages.', isBoard: true, host: 'board.example.org' },
      { title: 'Course Syllabus', text: 'Grading and policies.' }
    ]
  })
  assert.ok(share)
  assert.deepEqual(share.flags, ['others', 'own', 'others', undefined])
  assert.deepEqual(share.listLabels, ['GROUP 2'])
  assert.equal(share.addressed.length, 1)
  assert.ok(share.note.includes('“GROUP 2”') && share.note.includes('Discuss the main points'))

  // Boards only (no lists): the board with a line for the student is theirs; an article on another host is left alone
  const boardsOnly = resolveStudentShare({
    identities: [me],
    instructions: 'Post your reflection on your board.',
    sources: [
      { title: 'Board A', text: 'Anouk: What is a fair wage, in your own words and from the reading?', isBoard: true, host: 'board.example.org' },
      { title: 'Board B', text: board, isBoard: true, host: 'board.example.org' },
      { title: 'A news article', text: 'Wages rose last year.', isBoard: true, host: 'news.example.com' }
    ]
  })
  assert.deepEqual(boardsOnly?.flags, ['others', 'own', undefined])

  // Nothing split, or the student named nowhere: nothing changes
  assert.equal(resolveStudentShare({ identities: [me], instructions: 'Write two pages.', sources: [{ title: 'Syllabus', text: 'x' }] }), null)
  assert.equal(resolveStudentShare({ identities: [{ first: 'Zed', last: 'Nobody' }], instructions: GROUP_LISTS, sources: [] }), null)
  assert.equal(resolveStudentShare({ identities: [], instructions: GROUP_LISTS, sources: [] }), null)
}

async function studentShareGatherCase(dir: string): Promise<void> {
  const boardHref = (g: number): string => `https://board.example.org/b/m4-group-${g}`
  const tree = (): CourseTree => ({
    version: 1,
    sourceId: 'fake',
    courseName: COURSE,
    courseUrl: COURSE_URL,
    readAt: T0,
    nodes: [
      n({ id: 'file:syllabus', kind: 'file', title: 'Course Syllabus', fileName: 'syllabus.pdf' }),
      n({ id: 'module:m4', kind: 'module', title: 'Module 4: Labor', order: 1 }),
      n({
        id: 'assignment:vr4',
        parentId: 'module:m4',
        kind: 'assignment',
        title: 'Mod 4 Assigned Video Reflection',
        readable: false,
        url: `${ORIGIN}/dropbox/view?db=44&ou=501`,
        description: `Record a two minute video reflection answering your assigned question.\n${GROUP_LISTS}`,
        descriptionLinks: [1, 2, 3].map((g) => ({ text: `GROUP ${g}`, href: boardHref(g) }))
      })
    ]
  })
  const boards: Record<string, string> = {
    [boardHref(1)]: 'teacher\nAnouk: What is a fair wage, in your own words and from the reading?\n' + PARA('group one', 1),
    [boardHref(2)]: 'teacher\nTovah: Discuss the main points and the evidence presented. Is it compelling?\n' + PARA('group two', 1),
    [boardHref(3)]: 'teacher\nJory: Explain the difference between nominal and real wages in the reading.\n' + PARA('group three', 1)
  }
  const run = async (
    sub: string,
    read: (link: { text: string; href: string }) => string,
    extra: { budgetChars?: number } = {}
  ): Promise<{ r: NonNullable<Awaited<ReturnType<typeof gatherCourseFirstContext>>>; opened: string[]; logs: string[] }> => {
    const opened: string[] = []
    const logs: string[] = []
    const r = await gatherCourseFirstContext({
      course: { name: COURSE, courseUrl: COURSE_URL },
      assignment: ref({ title: 'Mod 4 Assigned Video Reflection', url: `${ORIGIN}/dropbox/view?db=44&ou=501`, pageText: 'Mod 4 Assigned Video Reflection', accountMenuText: 'Tovah Quillfeather\nProfile\nAccount Settings\nLog Out' }),
      sources: [fakeSource({ tree, docs: { 'file:syllabus': doc('Syllabus. ' + PARA('syllabus', 1)) }, calls: { list: 0, read: [] } })],
      ctx: ctx(logs),
      store: new CourseModel(join(dir, sub)).tree,
      readOutside: async (link) => {
        opened.push(link.text)
        return { title: `Module 4 (${link.text}) - Labor`, text: read(link), how: 'text' }
      },
      ...extra
    })
    assert.ok(r)
    return { r, opened, logs }
  }

  // The student's board holds a line written to them: the split is certain, other boards are not opened
  const sure = await run('share-sure', (link) => boards[link.href])
  const titles = sure.r.packed.map((s) => s.title)
  assert.equal(titles[0], STUDENT_SHARE_NOTE_TITLE, 'the package opens with what is assigned to the student')
  const own = titles.findIndex((t) => t.includes('(GROUP 2)'))
  assert.ok(titles[own].endsWith(OWN_SHARE_MARK), 'the student’s board is marked as theirs')
  assert.ok(own < titles.findIndex((t) => t === 'Course Syllabus'), 'and comes before general material')
  assert.deepEqual(sure.opened, ['GROUP 2'], 'only the student’s board was opened, and first')
  assert.equal(sure.r.left.filter((l) => /other students; not opened/.test(l.why)).length, 2)
  assert.ok(sure.r.instructionsText.includes('Tovah: Discuss the main points'), 'the question written to the student is part of the instructions')
  assert.ok(!sure.logs.some((l) => /Tovah|Quillfeather|Anouk|Jory/.test(l)), 'no student’s name is ever logged')
  // The eval's reader sees the mark in the head line
  const material = parsePackageBlocks(sure.r.block).filter((b) => b.kind === 'material').flatMap((b) => splitMaterialSources(b.text))
  assert.ok(material.some((m) => m.title.includes('(GROUP 2)') && m.title.includes(OWN_SHARE_MARK)))

  // A first name alone and no line written to the student: not certain, so the other boards are
  // still read, marked as other students' and put last
  const unsure = await run('share-unsure', (link) => PARA(link.text, 1))
  assert.deepEqual(unsure.opened, ['GROUP 2', 'GROUP 1', 'GROUP 3'], 'the student’s board first, then the others')
  const uTitles = unsure.r.packed.map((s) => s.title)
  const others = uTitles.filter((t) => t.endsWith(OTHERS_SHARE_MARK))
  assert.equal(others.length, 2, 'the other groups’ boards are marked')
  assert.ok(uTitles.indexOf(others[0]) > uTitles.indexOf('Course Syllabus'), 'and come last')

  // Other students' parts are given whole or not at all when the package is tight
  const tight = await run('share-tight', (link) => (link.text === 'GROUP 2' ? PARA('mine', 1) : PARA(link.text, 2).repeat(40)), { budgetChars: 4000 })
  assert.ok(tight.r.packed.some((s) => s.title.includes('(GROUP 2)')), 'the student’s board is in')
  assert.ok(tight.r.packed.some((s) => s.title === 'Course Syllabus'), 'the syllabus is in')
  assert.ok(!tight.r.packed.some((s) => s.title.endsWith(OTHERS_SHARE_MARK)), 'no cut pieces of other students’ boards')
  assert.equal(tight.r.left.filter((l) => /other students; left out for size/.test(l.why)).length, 2)

  // Ten boards for ten groups and a reading link after them: the reading is still read, because
  // other students' boards do not count toward the limit of pages opened
  const many = (): CourseTree => {
    const t = tree()
    const a = t.nodes.find((x) => x.id === 'assignment:vr4')!
    const names = ['Anouk B.', 'Bram C.', 'Calla D.', 'Dov E.', 'Esme F.', 'Farid G.', 'Greta H.', 'Hollis I.', 'Ines J.', 'Jory K.', 'Kestrel L.']
    const groups = Array.from({ length: 10 }, (_, g) => `GROUP ${g + 1}: ${names[g]}, ${g === 6 ? 'Tovah Q.' : names[g + 1]}, Lucan M.${g}`.replace(/M\.\d+/, 'M.'))
    a.description = `Record a two minute video reflection answering your assigned question.\n${groups.join('\n')}`
    a.descriptionLinks = [
      ...groups.map((text, g) => ({ text, href: `https://board.example.org/b/many-${g + 1}` })),
      { text: 'The assigned reading', href: 'https://reading.example.org/wages' }
    ]
    return t
  }
  const openedMany: string[] = []
  const manyRes = await gatherCourseFirstContext({
    course: { name: COURSE, courseUrl: COURSE_URL },
    assignment: ref({ title: 'Mod 4 Assigned Video Reflection', url: `${ORIGIN}/dropbox/view?db=44&ou=501`, pageText: 'x', accountMenuText: 'Tovah Quillfeather\nLog Out' }),
    sources: [fakeSource({ tree: many, docs: { 'file:syllabus': doc('Syllabus. ' + PARA('syllabus', 1)) }, calls: { list: 0, read: [] } })],
    ctx: ctx([]),
    store: new CourseModel(join(dir, 'share-many')).tree,
    readOutside: async (link) => {
      openedMany.push(link.href)
      return { title: link.href.includes('reading') ? 'Wages: a reading' : 'A group board', text: PARA(link.href, 1), how: 'text' }
    }
  })
  assert.ok(manyRes)
  assert.deepEqual(openedMany, ['https://board.example.org/b/many-7', 'https://reading.example.org/wages'], 'first name + initial is certain: one board and the reading')
  assert.equal(manyRes.left.filter((l) => /other students; not opened/.test(l.why)).length, 9)
  assert.ok(manyRes.left.every((l) => !/Anouk|Bram|Tovah/.test(l.title)), 'a link that is a list of students is named by its label only')

  // Nobody signed in is known: no split is resolved, and at most MAX_OUTSIDE_LINKS pages are opened
  let openedBlind = 0
  const blind = await gatherCourseFirstContext({
    course: { name: COURSE, courseUrl: COURSE_URL },
    assignment: ref({ title: 'Mod 4 Assigned Video Reflection', url: `${ORIGIN}/dropbox/view?db=44&ou=501`, pageText: 'x' }),
    sources: [fakeSource({ tree: many, docs: { 'file:syllabus': doc('Syllabus. ' + PARA('syllabus', 1)) }, calls: { list: 0, read: [] } })],
    ctx: ctx([]),
    store: new CourseModel(join(dir, 'share-blind')).tree,
    readOutside: async (link) => {
      openedBlind++
      return { title: 'A page', text: PARA(link.href, 1), how: 'text' }
    }
  })
  assert.ok(blind)
  assert.equal(openedBlind, 8, 'the limit of pages opened for one task')
  assert.equal(blind.left.filter((l) => /over the limit of outside pages/.test(l.why)).length, 3)
  assert.ok(!blind.packed.some((s) => s.title === STUDENT_SHARE_NOTE_TITLE), 'nothing is claimed about the student')
}

/** A scan saved unread by the older reader is read again once; one saved by this reader is not. */
async function staleScanCase(dir: string): Promise<void> {
  const course = { name: COURSE, courseUrl: COURSE_URL }
  const vr8: AssignmentRef = ref({ title: 'Module 8 Video Reflection', url: `${ORIGIN}/dropbox/view?db=18&ou=501`, pageText: 'Submit your reflection here.' })
  const store = new CourseModel(join(dir, 'stale-scan')).tree
  const scanned = doc('', { quality: 'scanned', kind: 'pdf', pages: 9, imagePages: 9 })
  const tree = courseTree()
  store.saveTree({ ...tree, courseName: COURSE })
  store.saveItem(COURSE, { nodeId: 'file:m8a', doc: scanned }) // no readerVersion: the older reader
  const calls: FakeCalls = { list: 0, read: [] }
  const nowRead = doc('Labor supply notes, now read from the scanned pages. ' + PARA('scan', 1), { recognizedPages: 9, imagePages: 9, pages: 9 })
  const logs: string[] = []
  const run = (): ReturnType<typeof gatherCourseFirstContext> =>
    gatherCourseFirstContext({ course, assignment: vr8, sources: [fakeSource({ tree: courseTree, docs: { 'file:m8a': nowRead }, calls })], ctx: ctx(logs), store, now: () => T0 + 60_000 })
  const r = await run()
  assert.ok(r)
  assert.ok(calls.read.includes('file:m8a'), 'the stale scan was read again')
  assert.ok(r.packed.some((x) => x.title === 'Labor Supply Notes'), 'and its text is now in the package')
  assert.ok(logs.some((l) => /is a scan, read again because an older version could not read it: read whole, 9 page\(s\) by text recognition/.test(l)), logs.join('\n'))
  assert.equal(store.loadItem(COURSE, 'file:m8a')?.readerVersion, DOCUMENT_READER_VERSION)
  // A scan this reader could not read is saved with its version and not tried again
  store.saveItem(COURSE, { nodeId: 'file:m8a', doc: scanned, readerVersion: DOCUMENT_READER_VERSION })
  calls.read.length = 0
  const again = await run()
  assert.ok(again)
  assert.ok(!calls.read.includes('file:m8a'), 'not read again')

  // Which saved reads are worth doing again: an older reader's scan, or its nearly empty PDF
  const stampOnly = doc('Downloaded from the archive.\n'.repeat(17), { kind: 'pdf', pages: 17 })
  assert.equal(isStaleRead({ nodeId: 'a', doc: stampOnly }), true, 'a 17-page PDF saved with a stamp a page')
  assert.equal(isStaleRead({ nodeId: 'a', doc: stampOnly, readerVersion: DOCUMENT_READER_VERSION }), false, 'this reader already tried')
  assert.equal(isStaleRead({ nodeId: 'a', doc: doc('Rules. '.repeat(900), { kind: 'pdf', pages: 4 }) }), false, 'a PDF with real text is kept')
  assert.equal(isStaleRead({ nodeId: 'a', doc: doc('One short page.', { kind: 'pdf', pages: 1 }) }), false, 'a short handout is kept')
  assert.equal(isStaleRead({ nodeId: 'a', doc: doc('A short page of notes.', { kind: 'html' }) }), false, 'only PDFs have page pictures')
}

export const suite: TestSuite = {
  name: 'course-first grounding (place, select, pack whole)',
  run: async (sctx) => {
    const dir = mkdtempSync(join(tmpdir(), 'course-first-test-'))
    try {
      sctx.step?.('addresses and placement')
      addressCases()
      sctx.step?.('thin weekly item → unit + series + syllabus')
      thinWeeklyCase()
      fileHandoutCase()
      unitNamingCase()
      authorYearCase()
      rubricCase()
      outsideLinksCase()
      runFlowCases()
      await recordingSheetCase()
      sctx.step?.('the student’s own part of a split')
      studentShareCases()
      await studentShareGatherCase(dir)
      await staleScanCase(dir)
      sctx.step?.('snapshot store')
      storeCases(join(dir, 'store'))
      sctx.step?.('gather: tree, reads, block')
      await gatherCases(dir)
      sctx.step?.('quality gate and budget')
      await qualityAndBudgetCases(dir)
      spreadCase()
      missingQuestionCases()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
    console.log('  ✓ course-first: address/title/number placement, unit + series + syllabus, file handout, named units/authors/titles, rubric, outside links, store, tree refresh/fallback, quality gate, budget spread, block parse, missing question')
  }
}
