/**
 * Two selection rules found on the real courses (docs/quality/benchmark.md "The course so far"):
 *  - a work named by a name alone ("the articles by Okafor, Lindqvist and Moreau");
 *  - an assignment with no teaching unit of its own draws on the course so far.
 * An invented course listed newest first, readings listed twice, a paper between the units, a
 * workshop week that teaches nothing readable, a project outside the sequence. Zero network.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  COURSE_SO_FAR_MAX_NEW_READS,
  COURSE_THIN_MATERIAL_CHARS,
  type AssignmentRef,
  type CourseNode,
  type CourseSource,
  type CourseSourceContext,
  type CourseTree,
  type DocumentText
} from '../../electron/services/autofill/portal/course/course-source'
import { NAME_WORKS_MAX, activityHandoutOf, bracketListsIn, nameWrittenIn, selectForAssignment, titleNameParts, titleWordPairs } from '../../electron/services/autofill/portal/course/course-select'
import { isDocumentAddress } from '../../electron/services/autofill/portal/documents/document-extractor'
import { createOutsidePageReader } from '../../electron/services/autofill/portal/documents/outside-page-reader'
import { gatherCourseFirstContext } from '../../electron/services/autofill/portal/course/course-first-grounding'
import { CourseSnapshotStore } from '../../electron/services/autofill/portal/course/course-snapshot-store'
import type { TestSuite } from './suites'

const ORIGIN = 'https://lms.example.edu'
const COURSE_URL = `${ORIGIN}/course/777/home`
const COURSE = 'MARS 210 Harbours and Their People'

let seq = 0
function n(p: Partial<CourseNode> & Pick<CourseNode, 'id' | 'kind' | 'title'>): CourseNode {
  return { parentId: null, order: seq++, readable: p.kind === 'file', ...p }
}

/** Newest first, as some instructors list a course; every reading is also in a "Readings" folder. */
function harbourCourse(): CourseTree {
  seq = 0
  const nodes: CourseNode[] = [
    n({ id: 'module:project', kind: 'module', title: 'FINAL PROJECT' }),
    n({ id: 'assignment:project', parentId: 'module:project', kind: 'assignment', title: 'Final Project Presentation', readable: false, url: `${ORIGIN}/dropbox/view?db=90&ou=777` }),
    n({ id: 'module:m4', kind: 'module', title: 'Module 4 - Workshop week' }),
    n({ id: 'file:m4-page', parentId: 'module:m4', kind: 'file', title: 'Workshop plan' }),
    n({ id: 'discussion:m4', parentId: 'module:m4', kind: 'discussion', title: 'Module 4: What stayed with you?', readable: false, url: `${ORIGIN}/discussions/view?topic=44&ou=777` }),
    n({ id: 'module:m3', kind: 'module', title: 'Module 3 - Tides and Trade' }),
    n({ id: 'module:m3-read', parentId: 'module:m3', kind: 'module', title: 'Mod 3 Assigned Readings' }),
    n({ id: 'file:m3-r1', parentId: 'module:m3-read', kind: 'file', title: 'Tide Ledgers - Quillfeather (12 pp)', fileName: 'tide-ledgers.pdf' }),
    n({ id: 'assignment:m3', parentId: 'module:m3', kind: 'assignment', title: 'Module 3 Reflection', readable: false, url: `${ORIGIN}/dropbox/view?db=30&ou=777` }),
    n({ id: 'module:paper1', kind: 'module', title: 'REFLECTION PAPER #1' }),
    n({ id: 'assignment:paper1', parentId: 'module:paper1', kind: 'assignment', title: 'Reflection Paper #1', readable: false, url: `${ORIGIN}/dropbox/view?db=21&ou=777` }),
    n({ id: 'module:m2', kind: 'module', title: 'Module 2 - Pilots' }),
    n({ id: 'module:m2-read', parentId: 'module:m2', kind: 'module', title: 'Mod 2 Assigned Readings' }),
    n({ id: 'file:m2-r1', parentId: 'module:m2-read', kind: 'file', title: 'Ports Without Pilots - Okonjo', fileName: 'ports-without-pilots.pdf' }),
    n({ id: 'file:m2-r2', parentId: 'module:m2-read', kind: 'file', title: 'Brightwater - Saltmarsh Commons', fileName: 'saltmarsh.pdf' }),
    n({ id: 'module:m1', kind: 'module', title: 'Module 1 - Introduction' }),
    n({ id: 'module:m1-read', parentId: 'module:m1', kind: 'module', title: 'Mod 1 Assigned Readings' }),
    n({ id: 'file:m1-r1', parentId: 'module:m1-read', kind: 'file', title: 'Harbour Harm - Quillfeather & Marlowe', fileName: 'harbour-harm.pdf' }),
    n({ id: 'module:syllabus', kind: 'module', title: 'SYLLABUS' }),
    n({ id: 'file:syllabus', parentId: 'module:syllabus', kind: 'file', title: 'MARS 210 Syllabus', fileName: 'syllabus.pdf' }),
    n({ id: 'module:readings', kind: 'module', title: 'READINGS' }),
    n({ id: 'module:readings-m1', parentId: 'module:readings', kind: 'module', title: 'Module 1 Readings' }),
    n({ id: 'file:lib-m1-r1', parentId: 'module:readings-m1', kind: 'file', title: '"Harbour Harm" by Quillfeather & Marlowe', fileName: 'harbour-harm.pdf' }),
    n({ id: 'module:readings-m2', parentId: 'module:readings', kind: 'module', title: 'Module 2 Readings' }),
    n({ id: 'file:lib-m2-r1', parentId: 'module:readings-m2', kind: 'file', title: '"Ports Without Pilots" by Okonjo', fileName: 'ports-without-pilots.pdf' }),
    n({ id: 'module:slides', kind: 'module', title: 'LECTURE SLIDES' }),
    n({ id: 'file:slides-1', parentId: 'module:slides', kind: 'file', title: 'Module 1 Lecture Slides - Introduction', fileName: 'm1.pdf' }),
    n({ id: 'file:slides-2', parentId: 'module:slides', kind: 'file', title: 'Module 2 Lecture Slides - Pilots', fileName: 'm2.pdf' }),
    n({ id: 'file:slides-3', parentId: 'module:slides', kind: 'file', title: 'Module 3 Lecture Slides - Tides and Trade', fileName: 'm3.pdf' }),
    n({ id: 'module:start', kind: 'module', title: 'Getting Started' }),
    n({ id: 'file:tech', parentId: 'module:start', kind: 'file', title: 'How to use the portal', fileName: 'howto.pdf' })
  ]
  return { version: 1, sourceId: 'fake', courseName: COURSE, courseUrl: COURSE_URL, readAt: Date.UTC(2031, 2, 1), nodes }
}

function ref(p: Partial<AssignmentRef> & Pick<AssignmentRef, 'title'>): AssignmentRef {
  return { url: `${ORIGIN}/elsewhere/0`, pageText: '', isDeliverable: true, ...p }
}

function nameCases(): void {
  // Which parts of a listed title are names
  // Which side is the author is not known: both sides of one or two capitalised words are names
  assert.deepEqual(titleNameParts('Tide Ledgers - Quillfeather (12 pp)'), [['Tide Ledgers'], ['Quillfeather']])
  assert.deepEqual(titleNameParts('Brightwater - Saltmarsh Commons'), [['Brightwater'], ['Saltmarsh Commons']])
  assert.deepEqual(titleNameParts('"Harbour Harm" by Quillfeather & Marlowe'), [['Harbour Harm'], ['Quillfeather', 'Marlowe']])
  assert.deepEqual(titleNameParts('Markets and Ports - Okonjo et al'), [['Markets', 'Ports'], ['Okonjo']])
  assert.deepEqual(titleNameParts('Sewing Hope CH. 1 - Adler-Milstein & Klein'), [['Adler-Milstein', 'Klein']])
  assert.deepEqual(titleNameParts('Module 2 Lecture Slides - Pilots'), [['Lecture Slides'], ['Pilots']])
  assert.deepEqual(titleNameParts('Code of Conduct and Enforcement - IEDC'), [['IEDC']], 'a part with small words is a title, not a name')
  assert.deepEqual(titleNameParts('Lecture Notes'), [], 'no separator: nothing to tell apart')
  assert.deepEqual(titleNameParts('Week 3 - May'), [], 'a month is not a name')

  // Written as a name: same capitals, inside a sentence, never in lower case in the same text
  const text = 'You have read the articles by Okonjo, Brightwater and (Quillfeather) this month, and\nSaltmarsh Commons as well. Pilots matter. The pilots of small ports are few.\n\nMarlowe is not required.'
  assert.equal(nameWrittenIn('Okonjo', text), true)
  assert.equal(nameWrittenIn('Brightwater', text), true)
  assert.equal(nameWrittenIn('Quillfeather', text), true)
  assert.equal(nameWrittenIn('Pilots', text), false, 'the first word of a sentence has a capital anyway; and it is an ordinary word here')
  assert.equal(nameWrittenIn('Marlowe', text), false, 'the first word of a paragraph')
  assert.equal(nameWrittenIn('Saltmarsh Commons', text), true, 'a wrapped line is the same sentence')
  assert.equal(nameWrittenIn('Okon', text), false, 'whole words only')
  assert.equal(nameWrittenIn('Harbour Harm', 'We discussed Harbour Harm last week.'), true)

  // In the selection: a name names its work; a name on several works names none of them alone
  const tree = harbourCourse()
  const named = (pageText: string): string[] =>
    selectForAssignment(tree, ref({ title: 'Module 3 Reflection', url: `${ORIGIN}/dropbox/view?db=30&ou=777`, pageText }))
      .picks.filter((p) => p.role === 'named' && p.part === 'content')
      .map((p) => p.nodeId)
  assert.deepEqual(named('Compare the articles by Okonjo and Brightwater with this week’s reading.'), ['file:m2-r1', 'file:m2-r2', 'file:lib-m2-r1'])
  assert.deepEqual(named('Use what Quillfeather and Marlowe argue.'), ['file:m1-r1', 'file:lib-m1-r1'], 'both names of a two-author work')
  assert.deepEqual(named('Nothing here names a reading; pilots are mentioned in passing.'), [])
  const two = harbourCourse()
  two.nodes.push(n({ id: 'file:extra', parentId: 'module:readings', kind: 'file', title: 'Further Work - Okonjo', fileName: 'okonjo-further.pdf' }))
  assert.ok(
    !selectForAssignment(two, ref({ title: 'Module 3 Reflection', url: `${ORIGIN}/dropbox/view?db=30&ou=777`, pageText: 'Compare the article by Okonjo with the lecture.' })).picks.some((p) => p.role === 'named'),
    'a name that stands on two works points at neither'
  )
  assert.equal(NAME_WORKS_MAX, 1)

  // Called by two words of the title, in a bracketed list whose every item is one listed work
  assert.deepEqual(titleWordPairs('Gullwatch - Sacred Coves - Faith and the Shore'), ['sacred coves'], 'pairs stay inside one part; small words break a pair')
  assert.deepEqual(titleWordPairs('Sandbar - Bali Lagoon System'), ['bali lagoon', 'lagoon system'])
  assert.deepEqual(bracketListsIn('Read the three pieces on tides (tide ledgers, saltmarsh\ncommons, and harbour harm). Bring a pen (or a pencil).'), [['tide ledgers', 'saltmarsh commons', 'harbour harm']])
  assert.deepEqual(bracketListsIn('(one item only) and (a very long item that goes on for many more words than six, second)'), [])
  assert.deepEqual(
    named('Before class, reread the three pieces on trade (tide ledgers, the saltmarsh commons, harbour harm).'),
    ['file:m3-r1', 'file:m2-r2', 'file:m1-r1', 'file:lib-m1-r1'],
    'every item is one listed work'
  )
  assert.deepEqual(named('Think about tide ledgers, saltmarsh commons and harbour harm as you write.'), [], 'the same words in running prose name nothing')
  assert.deepEqual(named('Bring your notes (saltmarsh commons, the weather that day).'), [], 'one item that is no listed work: not a list of works')
  const topic = harbourCourse()
  topic.nodes.push(n({ id: 'module:m5', kind: 'module', title: 'Module 5 - Saltmarsh Commons and Their Keepers' }))
  assert.ok(
    !selectForAssignment(topic, ref({ title: 'Module 3 Reflection', url: `${ORIGIN}/dropbox/view?db=30&ou=777`, pageText: 'Reread (saltmarsh commons, harbour harm).' })).picks.some((p) => p.role === 'named'),
    'two words a module is called by are a topic, not a work'
  )
}

function soFarCases(): void {
  const tree = harbourCourse()
  const sel = (a: AssignmentRef) => selectForAssignment(tree, a).courseSoFar

  // A paper between Module 2 and Module 3 in a course listed newest first: Modules 1–2, nearest
  // first, each document once (the "Readings" folder lists the same files again)
  const paper = sel(ref({ title: 'Reflection Paper #1', url: `${ORIGIN}/dropbox/view?db=21&ou=777`, pageText: 'Reflect on what the course has meant to you so far.' }))
  assert.equal(paper.courseLevel, true)
  assert.equal(paper.upTo, 2)
  assert.deepEqual(paper.nodeIds, ['file:m2-r1', 'file:m2-r2', 'file:slides-2', 'file:m1-r1', 'file:slides-1'])

  // Instructions that point at material by topic, not by name: the documents whose own or unit's
  // title carries their words are scored, a rarer word counting more; a word no title carries, or
  // one every title carries, counts nothing. The page's own text counts unless it is a menu.
  const TOPIC = 'Drawing on the harm-focused readings of this course, write a code of conduct for harbour pilots.'
  const topical = sel(ref({ title: 'Reflection Paper #1', url: `${ORIGIN}/dropbox/view?db=21&ou=777`, pageText: 'Reflect.', instructionsText: TOPIC })).topicShare ?? {}
  assert.ok(topical['file:m1-r1'] > topical['file:m2-r1'], `two rare words beat one common one: ${JSON.stringify(topical)}`)
  assert.equal(topical['file:m2-r1'], topical['file:m2-r2'], 'the unit\'s title counts for every document of the unit')
  assert.ok(topical['file:m2-r1'] > topical['file:slides-2'] && topical['file:slides-2'] > 0, JSON.stringify(topical))
  assert.equal(topical['file:slides-1'], undefined, 'no shared word: no score')
  assert.deepEqual(paper.topicShare ?? {}, {}, 'no instructions in the course: nothing is scored from the page text')
  // Instructions written only on the assignment's own page (a hand-in folder's text) are the
  // instructions: scored like the same text in the course (ECON/WGSS 361 final project, 2026-12-18)
  const onPage = sel(ref({ title: 'Reflection Paper #1', url: `${ORIGIN}/dropbox/view?db=21&ou=777`, pageText: TOPIC }))
  assert.deepEqual(onPage.topicShare ?? {}, topical, 'the page that is no menu is asked for the topic')
  // … and the course so far is read in that order, nearest unit first among equals: a read limit
  // stops before the off-topic documents, never before the on-topic ones of an early unit
  assert.deepEqual(onPage.nodeIds, ['file:m1-r1', 'file:m2-r1', 'file:m2-r2', 'file:slides-2', 'file:slides-1'])
  // A page that lists the course (a menu: more than PAGE_NAMED_MAX items) is not asked
  const MENU = ['Workshop plan', 'Tide Ledgers - Quillfeather (12 pp)', 'Ports Without Pilots - Okonjo', 'Brightwater - Saltmarsh Commons', 'Harbour Harm - Quillfeather & Marlowe', 'Module 1 Lecture Slides - Introduction', 'Module 2 Lecture Slides - Pilots', 'Module 3 Lecture Slides - Tides and Trade', 'How to use the portal']
  const menuPage = sel(ref({ title: 'Reflection Paper #1', url: `${ORIGIN}/dropbox/view?db=21&ou=777`, pageText: `${MENU.join('\n')}\n${TOPIC}` }))
  assert.deepEqual(menuPage.topicShare ?? {}, {}, 'a menu names every topic: not asked')
  assert.deepEqual(menuPage.nodeIds, paper.nodeIds, 'and the order stays nearest unit first')

  // A project outside the sequence (above the newest module): every counted unit, latest first.
  // "Getting Started" and the syllabus belong to no unit and are never offered.
  const project = sel(ref({ title: 'Final Project Presentation', url: `${ORIGIN}/dropbox/view?db=90&ou=777`, pageText: 'Present your project.' }))
  assert.equal(project.courseLevel, true)
  assert.equal(project.upTo, 4)
  assert.deepEqual(project.nodeIds.slice(0, 3), ['file:m4-page', 'file:m3-r1', 'file:slides-3'])
  assert.ok(!project.nodeIds.includes('file:tech') && !project.nodeIds.includes('file:syllabus'))

  // An assignment the course does not hold at all: its place is unknown, so every counted unit
  const lost = sel(ref({ title: 'Something the tree does not list', pageText: 'Write about the course.' }))
  assert.deepEqual([lost.courseLevel, lost.upTo, lost.nodeIds.length], [true, null, 8])

  // An assignment inside a teaching unit is not course-level; its own unit's documents are picks,
  // not offers
  const weekly = selectForAssignment(tree, ref({ title: 'Module 3 Reflection', url: `${ORIGIN}/dropbox/view?db=30&ou=777`, pageText: 'Reflect on this module.' }))
  assert.equal(weekly.courseSoFar.courseLevel, false)
  assert.equal(weekly.courseSoFar.upTo, 3)
  assert.ok(weekly.picks.some((p) => p.role === 'unit-material' && p.nodeId === 'file:m3-r1'))
  assert.ok(!weekly.courseSoFar.nodeIds.includes('file:m3-r1'), 'a pick is never offered again')

  // Instructions that name a unit are about that unit, wherever the item sits
  const namedUnit = sel(ref({ title: 'Reflection Paper #1', url: `${ORIGIN}/dropbox/view?db=21&ou=777`, pageText: 'Write about Module 2 only.' }))
  assert.equal(namedUnit.courseLevel, false)

  // A short course, oldest first: two counted weeks, then a unit for the final paper that holds
  // only its handout. The paper draws on both weeks (local Moodle 2026-12-12)
  seq = 0
  const short: CourseTree = {
    ...tree,
    nodes: [
      n({ id: 'module:w1', kind: 'module', title: 'Week 1: Ports' }),
      n({ id: 'file:w1-r', parentId: 'module:w1', kind: 'file', title: 'The Quay Book - Ashdown (6 pp)', fileName: 'quay-book.pdf' }),
      n({ id: 'module:w2', kind: 'module', title: 'Week 2: Ships' }),
      n({ id: 'file:w2-r', parentId: 'module:w2', kind: 'file', title: 'Keels and Crews - Varga (5 pp)', fileName: 'keels.docx' }),
      n({ id: 'module:final', kind: 'module', title: 'Final paper' }),
      n({ id: 'file:handout', parentId: 'module:final', kind: 'file', title: 'Final Paper Handout', fileName: 'handout.pdf' }),
      n({ id: 'assignment:final', parentId: 'module:final', kind: 'assignment', title: 'Final Paper', readable: false, url: `${ORIGIN}/dropbox/view?db=95&ou=777` })
    ]
  }
  const shortPaper = selectForAssignment(short, ref({ title: 'Final Paper', url: `${ORIGIN}/dropbox/view?db=95&ou=777`, pageText: 'Use both course readings.' })).courseSoFar
  assert.equal(shortPaper.upTo, 2)
  assert.deepEqual(shortPaper.nodeIds, ['file:w2-r', 'file:w1-r'], 'both weeks, nearest first; the handout is the paper\'s own instructions')
  // One number twice is one unit, not a count
  const twice: CourseTree = { ...short, nodes: short.nodes.map((x) => (x.id === 'module:w2' ? { ...x, title: 'Week 1: Ships' } : x)) }
  assert.deepEqual(selectForAssignment(twice, ref({ title: 'Final Paper', url: `${ORIGIN}/dropbox/view?db=95&ou=777` })).courseSoFar.nodeIds, [])

  // A course whose modules are not counted offers nothing
  const flat: CourseTree = { ...tree, nodes: tree.nodes.map((x) => ({ ...x, title: x.title.replace(/Module \d+|Mod \d+/g, 'Part') })) }
  assert.deepEqual(selectForAssignment(flat, ref({ title: 'Final Project Presentation', url: `${ORIGIN}/dropbox/view?db=90&ou=777` })).courseSoFar.nodeIds, [])
}

const body = (label: string, chars: number): string => `${label}. ${'Harbour pilots keep a ledger of every tide they advise on. '.repeat(Math.ceil(chars / 58))}`.slice(0, chars)
const doc = (text: string): DocumentText => ({ text, quality: 'text', kind: 'pdf', byteLength: text.length })

function fakeSource(docs: Record<string, DocumentText | null>, read: string[], tree: () => CourseTree = harbourCourse): CourseSource {
  return {
    id: 'fake',
    canServe: (u) => u.startsWith(ORIGIN),
    listCourse: async () => tree(),
    readItem: async (_t, node) => {
      read.push(node.id)
      const d = docs[node.id]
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

async function packCases(dir: string): Promise<void> {
  const course = { name: COURSE, courseUrl: COURSE_URL }
  const docs: Record<string, DocumentText | null> = {
    'file:syllabus': doc(body('Syllabus', 3_000)),
    'file:m4-page': doc('Workshop week: bring your draft.'),
    'file:m3-r1': doc(body('Tide Ledgers', 30_000)),
    'file:m2-r1': doc(body('Ports Without Pilots', 9_000)),
    'file:m2-r2': doc(body('Saltmarsh Commons', 6_000)),
    'file:m1-r1': doc(body('Harbour Harm', 20_000)),
    'file:lib-m1-r1': doc(body('Harbour Harm', 20_000)),
    'file:lib-m2-r1': doc(body('Ports Without Pilots', 9_000)),
    'file:slides-1': doc(body('Slides one', 2_500)),
    'file:slides-2': doc(body('Slides two', 2_000)),
    'file:slides-3': doc(body('Slides three', 3_500))
  }
  const run = async (sub: string, a: AssignmentRef, budgetChars?: number) => {
    const read: string[] = []
    const logs: string[] = []
    const r = await gatherCourseFirstContext({ course, assignment: a, sources: [fakeSource(docs, read)], ctx: ctx(logs), store: new CourseSnapshotStore(join(dir, sub)), ...(budgetChars ? { budgetChars } : {}) })
    assert.ok(r, 'a result')
    return { r, read, logs, material: r.packed.filter((s) => s.role === 'course-material').map((s) => s.title) }
  }

  // The paper: the room that is left goes to Modules 1–2, whole documents, the shortest first
  const paper = await run('paper', ref({ title: 'Reflection Paper #1', url: `${ORIGIN}/dropbox/view?db=21&ou=777`, pageText: 'Reflect on what the course has meant to you so far.' }))
  assert.deepEqual(paper.material, ['Module 2 Lecture Slides - Pilots', 'Module 1 Lecture Slides - Introduction', 'Brightwater - Saltmarsh Commons', 'Ports Without Pilots - Okonjo', 'Harbour Harm - Quillfeather & Marlowe'])
  assert.ok(paper.r.packed.every((s) => s.whole), 'whole documents only')
  assert.ok(!paper.material.some((t) => /Tide Ledgers|Module 3/.test(t)), 'nothing from a later module')
  assert.ok(paper.r.packed.findIndex((s) => s.role === 'syllabus') < paper.r.packed.findIndex((s) => s.role === 'course-material'), 'after the syllabus')
  assert.ok(paper.logs.some((l) => /the course so far \(units up to 2; the assignment has no teaching unit of its own\): 5 whole document\(s\) added of 5 listed/.test(l)))
  assert.ok((paper.r.materialSources ?? 0) >= 5, 'counted as material by the scorecard')

  // Little room: the documents that fit whole go in, a larger one is left out, none is cut
  const tight = await run('tight', ref({ title: 'Reflection Paper #1', url: `${ORIGIN}/dropbox/view?db=21&ou=777`, pageText: 'Reflect on what the course has meant to you so far.' }), 16_000)
  assert.deepEqual(tight.material, ['Module 2 Lecture Slides - Pilots', 'Module 1 Lecture Slides - Introduction', 'Brightwater - Saltmarsh Commons'])
  assert.ok(tight.r.packed.every((s) => s.whole))
  assert.ok(tight.logs.some((l) => /2 too large for the room left/.test(l)))

  // Instructions that point at readings by topic: the room goes to the documents that share the
  // topic first, then the shortest — the long reading on the topic is in, shorter ones off it wait
  const byTopic = await run(
    'topic',
    ref({
      title: 'Reflection Paper #1',
      url: `${ORIGIN}/dropbox/view?db=21&ou=777`,
      pageText: 'Reflect.',
      instructionsText: 'Drawing on the harm-focused readings of this course, write a code of conduct for harbour pilots.'
    }),
    30_000
  )
  assert.equal(byTopic.material[0], 'Harbour Harm - Quillfeather & Marlowe', `the reading on the topic goes in first: ${byTopic.material.join(' | ')}`)
  assert.ok(byTopic.r.packed.every((s) => s.whole), 'still whole documents only')
  assert.ok(!byTopic.material.includes('Module 1 Lecture Slides - Introduction') || byTopic.material.indexOf('Module 1 Lecture Slides - Introduction') > 0)

  // A weekly item in a teaching unit: its unit's reading is there, the rest of the course is not
  const weekly = await run('weekly', ref({ title: 'Module 3 Reflection', url: `${ORIGIN}/dropbox/view?db=30&ou=777`, pageText: 'Reflect on this module.' }))
  assert.deepEqual(weekly.material, [])
  assert.ok(weekly.r.packed.some((s) => s.role === 'unit-material' && /Tide Ledgers/.test(s.title)))
  assert.ok(!weekly.read.includes('file:m1-r1'), 'and nothing else of the course was read')

  // A discussion in a workshop week: the unit's only page is a few words (under
  // COURSE_THIN_MATERIAL_CHARS), so it draws on the course up to that week
  assert.ok('Workshop week: bring your draft.'.length < COURSE_THIN_MATERIAL_CHARS)
  const workshop = await run('workshop', ref({ title: 'Module 4: What stayed with you?', url: `${ORIGIN}/discussions/view?topic=44&ou=777`, pageText: 'Share one thing.' }))
  assert.ok(workshop.r.packed.some((s) => s.role === 'unit-material' && s.title === 'Workshop plan'))
  assert.equal(workshop.material.length, 7, 'every document of Modules 1–3, each once')
  assert.ok(workshop.logs.some((l) => /units up to 4; the package holds almost no course material/.test(l)))

  // A document the portal will not give is passed over, never a reason to stop
  docs['file:slides-2'] = null
  const gap = await run('gap', ref({ title: 'Reflection Paper #1', url: `${ORIGIN}/dropbox/view?db=21&ou=777`, pageText: 'Reflect on what the course has meant to you so far.' }))
  assert.equal(gap.material.length, 4)
  assert.ok(COURSE_SO_FAR_MAX_NEW_READS >= 20, 'a term of weekly decks and readings is read in one go')
  await topicTierCases(dir)
}

/**
 * A final project whose instructions are on its own page (ECON/WGSS 361, 2026-12-18): the first
 * unit's slides share the topic about as much as one long reading that scores a little higher.
 * By score alone the long reading filled the room and the slides were left out; within a tier the
 * shortest goes first, so the slides and the works beside them go in.
 */
async function topicTierCases(dir: string): Promise<void> {
  const tree = (): CourseTree => {
    seq = 0
    const nodes: CourseNode[] = [
      n({ id: 'module:m1', kind: 'module', title: 'Module 1 - Introduction' }),
      n({ id: 'file:slides', parentId: 'module:m1', kind: 'file', title: 'Module 1 Lecture Slides - Ethics and Harm', fileName: 'm1.pdf' }),
      n({ id: 'file:tides', parentId: 'module:m1', kind: 'file', title: 'Tide Tables', fileName: 'tides.pdf' }),
      n({ id: 'module:m2', kind: 'module', title: 'Module 2 - The Sea' }),
      n({ id: 'file:long', parentId: 'module:m2', kind: 'file', title: 'Harm, Duty and Ethics - Quill (40 pp)', fileName: 'quill.pdf' }),
      n({ id: 'file:rigging', parentId: 'module:m2', kind: 'file', title: 'Ship Rigging', fileName: 'rigging.pdf' }),
      n({ id: 'module:m3', kind: 'module', title: 'Module 3 - Signals' }),
      n({ id: 'file:knots', parentId: 'module:m3', kind: 'file', title: 'Knots', fileName: 'knots.pdf' }),
      n({ id: 'file:weather', parentId: 'module:m3', kind: 'file', title: 'Weather Signs', fileName: 'weather.pdf' }),
      n({ id: 'module:project', kind: 'module', title: 'FINAL PROJECT' }),
      n({ id: 'assignment:project', parentId: 'module:project', kind: 'assignment', title: 'Final Project Presentation', readable: false, url: `${ORIGIN}/dropbox/view?db=90&ou=777` })
    ]
    return { version: 1, sourceId: 'fake', courseName: COURSE, courseUrl: COURSE_URL, readAt: Date.UTC(2031, 2, 1), nodes }
  }
  const docs: Record<string, DocumentText | null> = {
    'file:slides': doc(body('Slides on ethics and harm', 6_000)),
    'file:long': doc(body('Harm, Duty and Ethics', 38_000)),
    'file:tides': doc(body('Tide Tables', 2_000)),
    'file:rigging': doc(body('Ship Rigging', 2_000)),
    'file:knots': doc(body('Knots', 2_000)),
    'file:weather': doc(body('Weather Signs', 2_000))
  }
  const read: string[] = []
  const logs: string[] = []
  const a = ref({ title: 'Final Project Presentation', url: `${ORIGIN}/dropbox/view?db=90&ou=777`, pageText: 'Build a framework from the ethics of this course: harm and duty.' })
  const share = selectForAssignment(tree(), a).courseSoFar.topicShare ?? {}
  assert.ok(share['file:long'] > share['file:slides'] && share['file:slides'] * 2 >= share['file:long'], `one tier, the long reading a little higher: ${JSON.stringify(share)}`)
  const r = await gatherCourseFirstContext({ course: { name: COURSE, courseUrl: COURSE_URL }, assignment: a, sources: [fakeSource(docs, read, tree)], ctx: ctx(logs), store: new CourseSnapshotStore(join(dir, 'tiers')), budgetChars: 44_000 })
  assert.ok(r, 'a result')
  const material = r.packed.filter((s) => s.role === 'course-material').map((s) => s.title)
  assert.equal(material[0], 'Module 1 Lecture Slides - Ethics and Harm', `the shorter work of the top tier first: ${material.join(' | ')}`)
  assert.ok(!material.includes('Harm, Duty and Ethics - Quill (40 pp)'), 'the long reading waits for room')
  assert.ok(material.length >= 3, `the room carries several complete works: ${material.join(' | ')}`)
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// A page that only points at its document; a document named after an activity
// ─────────────────────────────────────────────────────────────────────────────────────────────

const DECK = (week: number): string => `https://docs.google.com/presentation/d/FAKEdeckOfWeek${week}xxxxxxxx/edit?usp=sharing`
const SURVEY_DOC = 'https://docs.google.com/document/d/FAKEsurveyHandoutxxxxxx/edit'
const VIDEO = 'https://video.example.org/watch/lecture'

/** Each week is one short page that links the lecture video and the week's deck on a document host. */
function weeklyPagesCourse(): CourseTree {
  seq = 0
  const nodes: CourseNode[] = [
    n({ id: 'module:w1', kind: 'module', title: 'Week 1: Charts' }),
    n({ id: 'file:w1', parentId: 'module:w1', kind: 'file', title: 'Week 1: Lecture Video and Slides' }),
    n({ id: 'module:w2', kind: 'module', title: 'Week 2: Buoys' }),
    n({ id: 'file:w2', parentId: 'module:w2', kind: 'file', title: 'Week 2: Lecture Video and Slides' }),
    n({ id: 'module:w3', kind: 'module', title: 'Week 3: Survey workshop' }),
    n({ id: 'file:w3', parentId: 'module:w3', kind: 'file', title: 'Week 3: Lecture Video and Survey Guide' }),
    n({ id: 'assignment:survey', parentId: 'module:w3', kind: 'assignment', title: 'Harbour Survey', readable: false, url: `${ORIGIN}/dropbox/view?db=70&ou=778` }),
    n({ id: 'discussion:w3', parentId: 'module:w3', kind: 'discussion', title: 'Week 3: What will you remember?', readable: false, url: `${ORIGIN}/discussions/view?topic=73&ou=778` })
  ]
  return { version: 1, sourceId: 'fake', courseName: 'MARS 220 Charts and Buoys', courseUrl: `${ORIGIN}/course/778/home`, readAt: Date.UTC(2031, 2, 1), nodes }
}

async function linkedDocumentCases(dir: string): Promise<void> {
  // The address alone says whether it is a document
  assert.ok(isDocumentAddress(DECK(1)) && isDocumentAddress(SURVEY_DOC) && isDocumentAddress('https://files.example.org/a/reading.pdf'))
  assert.ok(!isDocumentAddress(VIDEO) && !isDocumentAddress('https://boards.example.org/wall/abc') && !isDocumentAddress('not an address'))

  // A document named after an activity of the course is that activity's handout
  const tree = weeklyPagesCourse()
  assert.equal(activityHandoutOf('Week 3: Lecture Video and Survey Guide: Harbour Survey Instructions Doc', tree.nodes)?.id, 'assignment:survey')
  assert.equal(activityHandoutOf('Week 1: Lecture Video and Slides: Week 1: Charts', tree.nodes), null)
  assert.equal(activityHandoutOf('Survey of harbours', tree.nodes), null, 'the whole title, in order')

  // Asked for the document only, the outside reader opens no tab when the document cannot be fetched
  let opened = 0
  const reader = createOutsidePageReader<number>({
    readDocumentLink: async () => null,
    open: async () => {
      opened++
      return 1
    },
    readText: async () => ({ title: 'A page', text: 'x'.repeat(4_000), hidden: false, signInWall: false }),
    close: async () => undefined,
    wait: async () => undefined
  })
  assert.equal(await reader({ text: 'Deck', href: DECK(1) }, new AbortController().signal, { documentOnly: true }), null)
  assert.equal(opened, 0, 'no tab for a document-only read')
  assert.ok(await reader({ text: 'Deck', href: DECK(1) }, new AbortController().signal))
  assert.equal(opened, 1, 'the full ladder still opens the page')

  const page = (text: string, links: Array<{ text: string; href: string }>): DocumentText => ({ text, quality: 'text', kind: 'html', byteLength: text.length, links })
  const docs: Record<string, DocumentText> = {
    'file:w1': page('Week 1. Watch the lecture on charts, then open the slides.', [{ text: 'Lecture video', href: VIDEO }, { text: 'Week 1: Charts', href: DECK(1) }]),
    'file:w2': page('Week 2. Watch the lecture on buoys, then open the slides.', [{ text: 'Lecture video', href: VIDEO }, { text: 'Week 2: Buoys', href: DECK(2) }]),
    'file:w3': page('Workshop week. Read the survey guide before class.', [{ text: 'Lecture video', href: VIDEO }, { text: 'Harbour Survey Instructions Doc', href: SURVEY_DOC }])
  }
  const outside: Record<string, string> = {
    [DECK(1)]: body('Deck one: reading a chart', 5_000),
    [DECK(2)]: body('Deck two: buoys and marks', 4_000),
    [SURVEY_DOC]: body('Harbour survey: what to hand in', 6_000)
  }
  const source: CourseSource = {
    id: 'fake',
    canServe: (u) => u.startsWith(ORIGIN),
    listCourse: async () => weeklyPagesCourse(),
    readItem: async (_t, node) => (docs[node.id] ? { nodeId: node.id, doc: docs[node.id] } : null)
  }
  const store = new CourseSnapshotStore(join(dir, 'linked'))
  const failing = new Set<string>([DECK(2)])
  const run = async () => {
    const asked: Array<{ href: string; documentOnly: boolean }> = []
    const logs: string[] = []
    const r = await gatherCourseFirstContext({
      course: { name: 'MARS 220 Charts and Buoys', courseUrl: `${ORIGIN}/course/778/home` },
      assignment: ref({ title: 'Week 3: What will you remember?', url: `${ORIGIN}/discussions/view?topic=73&ou=778`, pageText: 'Share one thing.', isDeliverable: false }),
      sources: [source],
      ctx: ctx(logs),
      store,
      readOutside: async (link, _signal, opts) => {
        asked.push({ href: link.href, documentOnly: Boolean(opts?.documentOnly) })
        const text = failing.has(link.href) ? '' : outside[link.href]
        return text ? { title: link.text, text, how: 'text' } : null
      }
    })
    assert.ok(r, 'a result')
    return { r, asked, logs, titles: r.packed.map((s) => s.title) }
  }

  // First run: week 2's deck cannot be fetched. The unit's page brings its document (the survey's
  // handout, which is not teaching material), so the course so far is added: each earlier week's
  // page and the deck it points at. The video is never asked for.
  const first = await run()
  assert.ok(first.titles.includes('Week 3: Lecture Video and Survey Guide: Harbour Survey Instructions Doc'), 'the unit page’s document, named by its page and link')
  assert.ok(first.titles.includes('Week 1: Lecture Video and Slides: Week 1: Charts'), 'an earlier week’s deck')
  assert.ok(first.titles.includes('Week 1: Lecture Video and Slides') && first.titles.includes('Week 2: Lecture Video and Slides'), 'the pages themselves stay')
  assert.ok(!first.titles.some((t) => /Week 2: Buoys/.test(t)), 'a deck that could not be fetched is not there')
  assert.ok(!first.asked.some((a) => a.href === VIDEO), 'a link that is not a document is not followed')
  assert.equal(first.asked.find((a) => a.href === SURVEY_DOC)?.documentOnly, false, 'the unit’s own document: the full reading ladder')
  assert.ok(first.asked.filter((a) => a.href !== SURVEY_DOC).every((a) => a.documentOnly), 'the earlier weeks’ decks: as documents only, no tabs')
  assert.ok(first.r.packed.every((s) => s.whole))
  assert.ok(first.logs.some((l) => /units up to 3; the package holds almost no course material\): 3 whole document\(s\) added of 2 listed and 1 document\(s\) their pages point at, 1 not read yet/.test(l)), first.logs.join('\n'))

  // Second run: the deck that was read is saved with the course; the one that failed is tried again
  failing.clear()
  const second = await run()
  assert.ok(!second.asked.some((a) => a.href === DECK(1)), 'a saved deck is not fetched again')
  assert.ok(second.asked.some((a) => a.href === DECK(2) && a.documentOnly), 'a failed fetch was not saved as empty')
  assert.ok(second.titles.includes('Week 2: Lecture Video and Slides: Week 2: Buoys'))
  assert.ok(second.logs.some((l) => /4 whole document\(s\) added of 2 listed and 2 document\(s\) their pages point at/.test(l)))
}

export const suite: TestSuite = {
  name: 'the course so far; works named by a name alone',
  run: async () => {
    const dir = mkdtempSync(join(tmpdir(), 'course-so-far-test-'))
    try {
      nameCases()
      soFarCases()
      await packCases(dir)
      await linkedDocumentCases(dir)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
    console.log('  ✓ course so far: counted units, newest-first listing, place between units, duplicates once, whole documents by topic then shortest first, thin unit, names in listed titles')
    console.log('  ✓ linked documents: a page brings the document it points at, decks as documents only, saved once read, an activity’s handout is not teaching material')
  }
}
