/**
 * Study sessions, the cheat sheet and the Study side's part of an assignment's package (PLAN.md
 * S4: portal/study/study-engine.ts, study-export.ts, study-grounding.ts). Invented courses; temp
 * folders; the PDF is printed by the test's own hidden Electron window and read back with the
 * app's document reader. Zero network/API use.
 */
import { CourseModel } from '../../electron/services/autofill/portal/course-model/course-model'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readDocument } from '../../electron/services/autofill/portal/documents/document-reader'
import { type CourseKnowledgeIndex, type KnowledgeEntry, type KnowledgeItemKind } from '../../electron/services/autofill/portal/course-model/concept-types'
import { adaptCourse, courseProfileOf, emptyProfile, recordAnswer, type CourseProfile, type LearnerProfile } from '../../electron/services/autofill/portal/study/learner-profile'
import {
  buildCheatSheet,
  buildStudySession,
  cheatSheetHtml,
  entriesOfTopic,
  gapOf,
  topicIdOf,
  topicsOfCourse,
  CARD_MINUTES,
  CHEAT_SHEET_LINE_MAX,
  CHEAT_SHEET_MAX_CHARS,
  QUIZ_GAP,
  WHOLE_COURSE_TOPIC
} from '../../electron/services/autofill/portal/study/study-engine'
import { cheatSheetDocx, exportCheatSheet, pdfPageCount, safeSheetName } from '../../electron/services/autofill/portal/study/study-export'
import { studyNotesFor, withStudyNotes, STUDY_NOTES_MAX_CHARS, STUDY_NOTES_SOURCE_TITLE } from '../../electron/services/autofill/portal/study/study-grounding'
import { STUDENT_NOTES_SOURCE_KIND } from '../../electron/services/autofill/portal/course/course-source'
import { isAdministrativeSource } from '../../electron/services/autofill/portal/course/course-span'
import { sentSourcesFromBlock } from '../../electron/services/autofill/portal/deliver/deliverable-engine'
import { splitMaterialSources, parsePackageBlocks } from '../../electron/services/autofill/eval/package-blocks'
import { writeSyntheticSet } from '../eval/synthetic-set'
import { parseGroundingBlock } from '../../electron/services/autofill/portal/writing/writing-coverage'
import { anchorsFromContext } from '../../electron/services/autofill/portal/writing/writing-style'
import { planExam } from '../../electron/services/autofill/portal/study/study-planner'
import type { TestSuite } from './suites'

const DAY = 86_400_000
const NOW = new Date(2031, 2, 3, 9, 0).getTime()

let seq = 0
function entry(kind: KnowledgeItemKind, title: string, summary: string, unit: [string, string] | null, extra: Partial<KnowledgeEntry> = {}): KnowledgeEntry {
  seq++
  const source = unit ? `${unit[1]} slides` : 'Course syllabus'
  return {
    id: `e${seq}`,
    kind,
    title,
    summary,
    ...(unit ? { unitId: unit[0], unitTitle: unit[1] } : {}),
    keywords: summary
      .toLowerCase()
      .split(/[^a-z]+/)
      .filter((w) => w.length >= 5)
      .slice(0, 8),
    citations: [{ sourceId: `src:${source}`, sourceTitle: source, page: (seq % 9) + 1, ...(unit ? { unitId: unit[0], unitTitle: unit[1] } : {}) }],
    updatedAt: NOW,
    ...extra
  }
}

const U1: [string, string] = ['m1', 'Unit 1: Supply and Demand']
const U2: [string, string] = ['m2', 'Unit 2: Elasticity']
const U3: [string, string] = ['m3', 'Unit 3: Costs']

/** A problem-solving course: three units of formulas, worked examples and definitions. */
function quantIndex(): CourseKnowledgeIndex {
  seq = 0
  const entries: KnowledgeEntry[] = []
  for (const [u, word] of [
    [U1, 'market'],
    [U2, 'elasticity'],
    [U3, 'marginal']
  ] as const) {
    entries.push(
      entry('concept', `Why ${word} matters`, `The ${word} idea ties prices to the choices of buyers and sellers across the whole course.`, u),
      entry('definition', `${word} schedule`, `A table that lists the quantity chosen at each price, used to draw the ${word} curve.`, u),
      entry('formula', `${word} ratio`, `${word} ratio = change in quantity / change in price — read it as a slope.`, u, { detail: `R_${word} = dQ / dP` }),
      entry('formula', `${word} index`, `${word} index = total / base — compare two years with it.`, u, { detail: `I_${word} = T / B` }),
      entry('worked-example', `${word} example: price rises from 10 to 12`, `Quantity falls from 100 to 80, so the ${word} ratio is -10 units per dollar.`, u),
      entry('worked-example', `${word} example: a tax of 2`, `Buyers pay 1.20 more and sellers keep 0.80 less, so the ${word} burden is shared.`, u),
      entry('exam-topic', `${word} on the midterm`, `Expect one calculation and one graph question on the ${word} model.`, u)
    )
  }
  entries.push(entry('definition', 'Opportunity cost', 'The value of the next best choice that is given up when one is taken.', null))
  return { version: 1, courseKey: 'econ 210', courseName: 'ECON 210', subjectSignals: [], sources: {}, entries, studentNotes: [], updatedAt: NOW }
}

/** A seminar: arguments and concepts. */
function seminarIndex(): CourseKnowledgeIndex {
  seq = 100
  const u: [string, string] = ['w4', 'Week 4: Social contract']
  const entries = [
    entry('argument', 'Hobbes: order before liberty', 'Hobbes argues that people give up liberty to a sovereign because life without one is war.', u),
    entry('argument', 'Locke: consent limits power', 'Locke argues that government holds power in trust and loses it when it breaks that trust.', u),
    entry('argument', 'Rousseau: the general will', 'Rousseau argues that freedom is obeying a law one has given oneself with others.', u),
    entry('argument', 'Hume: no contract was signed', 'Hume argues that obedience rests on habit and interest, since no one ever consented.', u),
    entry('concept', 'State of nature', 'The condition of people before any government, used to test what government is for.', u),
    entry('definition', 'Sovereign', 'The person or body that holds final authority in a state.', u)
  ]
  return { version: 1, courseKey: 'phil 230', courseName: 'PHIL 230', subjectSignals: [], sources: {}, entries, studentNotes: [], updatedAt: NOW }
}

const profileFor = (p: LearnerProfile, course: string): CourseProfile => courseProfileOf(p, course)

function topicCases(): void {
  const index = quantIndex()
  const topics = topicsOfCourse(index)
  assert.deepEqual(topics.map((t) => t.id), ['m1', 'm2', 'm3', WHOLE_COURSE_TOPIC], 'course order; what has no unit is the course as a whole')
  assert.deepEqual(topics.map((t) => t.title), [U1[1], U2[1], U3[1], 'ECON 210'])
  assert.deepEqual(topics.map((t) => t.size), [1, 1, 1, 0.5])
  assert.equal(entriesOfTopic(index, 'm2').length, 7)
  assert.equal(topicIdOf({ unitTitle: 'Week 4 — Élasticité' }), 'unit:week-4-e-lasticite')
  assert.equal(topicIdOf({}), WHOLE_COURSE_TOPIC)
  // An entry that names no source is never studied from
  index.entries.push({ ...entry('concept', 'Uncited', 'Something nobody can check against the course.', U1), citations: [] })
  assert.equal(entriesOfTopic(index, 'm1').length, 7)
  // The plan takes these topics as they are
  const plan = planExam({ id: 'x', course: 'ECON 210', title: 'Midterm', at: '2031-03-14T10:00', source: 'manual', kind: 'exam' }, topicsOfCourse(quantIndex()), { nowMs: NOW })!
  assert.deepEqual(plan.topics.map((t) => t.id), ['m1', 'm2', 'm3', WHOLE_COURSE_TOPIC])
}

function sessionCases(): void {
  const index = quantIndex()
  const byId = new Map(index.entries.map((e) => [e.id, e]))
  let profile = emptyProfile(NOW)
  // Unit 1 is known, unit 2 was missed and is overdue, unit 3 and the rest are new
  profile = recordAnswer(profile, 'ECON 210', 'm1', 'good', NOW - 2 * DAY)
  profile = recordAnswer(profile, 'ECON 210', 'm1', 'good', NOW - DAY)
  profile = recordAnswer(profile, 'ECON 210', 'm2', 'again', NOW - 4 * DAY)

  const session = buildStudySession({ index, profile: profileFor(profile, 'ECON 210'), nowMs: NOW })
  assert.equal(session.courseType, 'quant')
  assert.equal(session.minutes, 25)
  assert.ok(session.plannedMinutes <= 25 && session.plannedMinutes >= 19, String(session.plannedMinutes))
  assert.deepEqual(session.topics.slice(0, 2).map((t) => [t.topicId, t.why]), [['m2', 'forgetting'], ['m3', 'new']], 'what is being forgotten first, then what is new')
  assert.ok(session.cards.length >= 4)
  assert.equal(session.cards.reduce((a, c) => a + c.minutes, 0), session.plannedMinutes)

  // Source-cited: every card is made of the words of entries of its topic and names their sources
  for (const c of session.cards) {
    assert.ok(c.citations.length >= 1 && c.citations.every((x) => x.sourceTitle && x.sourceId), c.id)
    assert.ok(c.entryIds.length >= 1)
    for (const id of c.entryIds) {
      const e = byId.get(id)!
      assert.ok(e, `card ${c.id} names a real entry`)
      assert.equal(e.unitId ?? WHOLE_COURSE_TOPIC, c.topicId)
      assert.ok(e.citations.some((x) => c.citations.some((y) => y.sourceId === x.sourceId)))
    }
    const shown = [c.front, c.body || '', c.back || '', ...(c.sides || []).map((s) => `${s.title} ${s.text}`)].join(' ')
    const own = c.entryIds.map((id) => byId.get(id)!).map((e) => `${e.title} ${e.summary} ${e.detail || ''}`).join(' ')
    for (const word of shown.split(/[^A-Za-z]+/).filter((w) => w.length >= 6)) assert.ok(own.includes(word), `"${word}" on card ${c.id} is not from its entry`)
    assert.equal(c.minutes, CARD_MINUTES[c.format])
  }
  // A shaky topic is shown and then asked; a new one is explained first
  const of = (topic: string): string[] => session.cards.filter((c) => c.topicId === topic).map((c) => c.format)
  assert.deepEqual(of('m2').slice(0, 2), ['worked-example', 'practice-problem'])
  const m2Cards = session.cards.filter((c) => c.topicId === 'm2')
  assert.notEqual(m2Cards[0].entryIds[0], m2Cards[1].entryIds[0], 'the problem to solve is not the example just worked through')
  const usedTwice = session.cards.filter((c) => c.format === 'worked-example' || c.format === 'practice-problem').map((c) => c.entryIds[0])
  assert.equal(new Set(usedTwice).size, usedTwice.length, 'no example is shown and then asked')
  assert.equal(of('m3')[0], 'explain')
  // The format follows the kind of entry: a worked example is never made of a definition
  for (const c of session.cards.filter((x) => x.format === 'worked-example' || x.format === 'practice-problem')) {
    assert.ok(['worked-example', 'formula'].includes(byId.get(c.entryIds[0])!.kind), c.id)
  }
  // No entry is used twice in one format; cards of a topic stay together
  const ids = session.cards.map((c) => c.id)
  assert.equal(new Set(ids).size, ids.length)
  const runs = session.cards.map((c) => c.topicId).filter((t, i, a) => i === 0 || a[i - 1] !== t)
  assert.equal(new Set(runs).size, runs.length, runs.join(' '))

  // Today's block narrows it; the plan's one topic means the whole course
  const block = buildStudySession({ index, profile: profileFor(profile, 'ECON 210'), nowMs: NOW, topicIds: ['m3'], minutes: 15 })
  assert.ok(block.cards.length > 0 && block.cards.every((c) => c.topicId === 'm3'))
  assert.ok(block.plannedMinutes <= 15)
  assert.equal(buildStudySession({ index, profile: profileFor(profile, 'ECON 210'), nowMs: NOW, topicIds: [WHOLE_COURSE_TOPIC] }).topics[0].topicId, 'm2')
  assert.equal(buildStudySession({ index, profile: profileFor(profile, 'ECON 210'), nowMs: NOW, topicIds: ['gone'] }).topics[0].topicId, 'm2', 'a topic the course no longer has does not empty the session')

  // One click changes the next session: "Quiz me" asks first, "Simpler" leaves the detail out
  const asked = buildStudySession({ index, profile: profileFor(adaptCourse(profile, 'ECON 210', 'quiz-me', NOW), 'ECON 210'), nowMs: NOW, topicIds: ['m3'] })
  assert.equal(asked.cards[0].format, 'practice-problem')
  const plain = buildStudySession({ index, profile: profileFor(adaptCourse(profile, 'ECON 210', 'simpler', NOW), 'ECON 210'), nowMs: NOW, topicIds: ['m3'] })
  assert.equal(plain.depth, 'plain')
  const longer = buildStudySession({ index, profile: profileFor(adaptCourse(profile, 'ECON 210', 'longer', NOW), 'ECON 210'), nowMs: NOW })
  assert.ok(longer.minutes === 30 && longer.plannedMinutes > session.plannedMinutes)

  // A seminar sets two positions side by side; it never works a problem
  const seminar = buildStudySession({ index: seminarIndex(), profile: profileFor(emptyProfile(NOW), 'PHIL 230'), nowMs: NOW })
  assert.equal(seminar.courseType, 'seminar')
  const compare = seminar.cards.find((c) => c.format === 'compare-arguments')!
  assert.ok(compare && compare.sides!.length === 2 && compare.entryIds.length === 2 && compare.citations.length === 2)
  assert.ok(seminar.cards.every((c) => c.format !== 'practice-problem' && c.format !== 'worked-example'))
  assert.equal(seminar.cards[0].format, 'explain')

  // A gap card hides a telling word of the entry's own sentence
  const gap = gapOf(entry('definition', 'Sovereign', 'The sovereign is the person or body that holds final authority in a state.', null))!
  assert.ok(gap.front.includes(QUIZ_GAP) && !/sovereign/i.test(gap.front))
  assert.equal(gap.back.toLowerCase(), 'sovereign')
  assert.equal(gapOf(entry('definition', 'Rent', 'Paid for land.', null, { keywords: [] })), null, 'nothing to hide: the card asks for the whole of it')
  // An example named by its own first words is shown once, not as a title over the same words
  const named = quantIndex()
  named.entries = [entry('worked-example', 'When the price rises from 10 to 12, the quantity…', 'When the price rises from 10 to 12, the quantity demanded falls from 80 to 72 units.', U1), ...named.entries]
  const first = buildStudySession({ index: named, profile: profileFor(emptyProfile(NOW), 'ECON 210'), nowMs: NOW, topicIds: ['m1'] }).cards.find((c) => c.format === 'worked-example')!
  assert.deepEqual([first.front, first.body], ['When the price rises from 10 to 12, the quantity demanded falls from 80 to 72 units.', undefined])
  const namedLine = buildCheatSheet({ index: named, profile: profileFor(emptyProfile(NOW), 'ECON 210'), nowMs: NOW }).sections.flatMap((x) => x.lines).find((l) => l.text.startsWith('When the price rises from 10 to 12'))!
  assert.equal(namedLine.label, '', 'and written once on the sheet')
  assert.ok(!cheatSheetHtml(buildCheatSheet({ index: named, profile: profileFor(emptyProfile(NOW), 'ECON 210'), nowMs: NOW })).includes('<b></b>'))
  const twice = gapOf(entry('definition', 'Elasticity', 'Elasticity of demand measures how much buyers respond, and elasticity above one is called elastic.', null))!
  assert.ok(!/elasticity/i.test(twice.front) && twice.front.split(QUIZ_GAP).length === 3, 'the word is hidden wherever it stands')

  // Nothing known about the course: a session with no cards, not an error
  const empty = buildStudySession({ index: { ...quantIndex(), entries: [] }, profile: profileFor(emptyProfile(NOW), 'ECON 210'), nowMs: NOW })
  assert.deepEqual([empty.cards.length, empty.plannedMinutes, empty.courseType], [0, 0, 'mixed'])
}

function sheetProfile(): LearnerProfile {
  let profile = emptyProfile(NOW)
  profile = recordAnswer(profile, 'ECON 210', 'm1', 'good', NOW - 2 * DAY)
  profile = recordAnswer(profile, 'ECON 210', 'm1', 'good', NOW - DAY)
  profile = recordAnswer(profile, 'ECON 210', 'm2', 'again', NOW - 4 * DAY)
  return profile
}

function sheetCases(): void {
  const index = quantIndex()
  index.entries.find((e) => e.title === 'marginal on the midterm')!.starred = true
  index.studentNotes.push(
    { id: 'n1', title: 'Prof said', body: 'The midterm takes the elasticity question straight from problem set 3.', unitId: 'm2', unitTitle: U2[1], pinnedToAutomation: true, updatedAt: NOW },
    { id: 'n2', title: 'Always', body: 'Label both axes on every graph.', pinnedToAutomation: false, updatedAt: NOW }
  )
  const profile = profileFor(sheetProfile(), 'ECON 210')
  const sheet = buildCheatSheet({ index, profile, nowMs: NOW, title: 'ECON 210 midterm — cheat sheet' })
  assert.deepEqual(sheet.sections.map((s) => [s.topicId, s.level]), [['m2', 'shaky'], ['m3', 'unseen'], [WHOLE_COURSE_TOPIC, 'unseen'], ['m1', 'solid']], 'the weakest topic first')
  assert.ok(sheet.chars <= CHEAT_SHEET_MAX_CHARS)
  // The student's own note leads its topic; a starred entry leads the course's own lines
  assert.deepEqual([sheet.sections[0].lines[0].kind, sheet.sections[0].lines[0].source], ['note', 0])
  assert.equal(sheet.sections[1].lines[0].label, 'marginal on the midterm')
  // Then formulas before definitions before worked examples, and a formula is given as its expression
  const m2Kinds = sheet.sections[0].lines.map((l) => l.kind)
  assert.deepEqual(m2Kinds.slice(1, 4), ['formula', 'formula', 'definition'])
  assert.equal(sheet.sections[0].lines[1].text, 'R_elasticity = dQ / dP')
  // Every line names its source
  for (const s of sheet.sections) for (const l of s.lines) assert.ok(l.source === 0 ? l.kind === 'note' : sheet.sources[l.source - 1], l.label)
  assert.deepEqual([...sheet.sources].sort(), ['Course syllabus', `${U1[1]} slides`, `${U2[1]} slides`, `${U3[1]} slides`].sort())

  // A course the student knows well still has a sheet: every topic solid is not an empty page
  let known = emptyProfile(NOW)
  for (const id of ['m1', 'm2', 'm3', WHOLE_COURSE_TOPIC]) {
    known = recordAnswer(known, 'ECON 210', id, 'good', NOW - 2 * DAY)
    known = recordAnswer(known, 'ECON 210', id, 'good', NOW - DAY)
  }
  const knownSheet = buildCheatSheet({ index: quantIndex(), profile: profileFor(known, 'ECON 210'), nowMs: NOW })
  assert.deepEqual(knownSheet.sections.map((x) => x.level), ['solid', 'solid', 'solid', 'solid'])
  assert.ok(knownSheet.sections.every((x) => x.lines.length > 0))

  // A note that names its unit by title alone leads that unit's section; it does not make a second one
  const byTitle = quantIndex()
  byTitle.studentNotes.push({ id: 'n9', title: 'From the review', body: 'The costs question is always the last one.', unitTitle: 'unit 3 — COSTS', pinnedToAutomation: true, updatedAt: NOW })
  const joined = buildCheatSheet({ index: byTitle, profile: profileFor(emptyProfile(NOW), 'ECON 210'), nowMs: NOW })
  assert.equal(joined.sections.filter((x) => x.heading === U3[1]).length, 1)
  assert.equal(joined.sections.find((x) => x.topicId === 'm3')!.lines[0].kind, 'note')
  assert.equal(joined.sections.length, 4)

  // Too little room: the weak topics keep their lines, the solid one loses its
  const small = buildCheatSheet({ index, profile, nowMs: NOW, maxChars: 900 })
  assert.ok(small.chars <= 900 && small.leftOut > 0)
  assert.ok(small.sections.some((s) => s.topicId === 'm2') && !small.sections.some((s) => s.topicId === 'm1'), small.sections.map((s) => s.topicId).join(' '))
  assert.ok(small.sources.every((_, i) => small.sections.some((s) => s.lines.some((l) => l.source === i + 1))), 'no source is listed that no line uses')
  // An exam's topics only
  const two = buildCheatSheet({ index, profile, nowMs: NOW, topicIds: ['m2', 'm3'] })
  assert.deepEqual(two.sections.map((s) => s.topicId), ['m2', 'm3'])
  // A long line is cut at a word
  const long = quantIndex()
  long.entries[0].summary = `${'The market clears when plans agree and '.repeat(12)}nothing is left over.`
  const cut = buildCheatSheet({ index: long, profile: profileFor(emptyProfile(NOW), 'ECON 210'), nowMs: NOW }).sections.flatMap((s) => s.lines).find((l) => l.label === 'Why market matters')!
  assert.ok(cut.text.length <= CHEAT_SHEET_LINE_MAX && cut.text.endsWith('…') && !/\s…$/.test(cut.text))
  // The page is self-contained and escapes what it shows
  index.entries[0].summary = 'Price < cost & "loss" follows.'
  const html = cheatSheetHtml(buildCheatSheet({ index, profile, nowMs: NOW }))
  assert.ok(html.includes('Price &lt; cost &amp; &quot;loss&quot; follows.'))
  assert.ok(!/<script|src=|href=|url\(/i.test(html), 'no script, nothing fetched')
  assert.equal(safeSheetName('ECON 210: Midterm / "final" <review>?'), 'ECON 210 Midterm final review')
  assert.equal(safeSheetName('../../etc'), 'etc')
  assert.equal(safeSheetName('..'), 'Cheat sheet', 'a name with nothing left is the plain one')
}

async function exportCases(dir: string): Promise<void> {
  const index = quantIndex()
  index.studentNotes.push({ id: 'n1', title: 'Prof said', body: 'The midterm takes the elasticity question straight from problem set 3.', unitId: 'm2', unitTitle: U2[1], pinnedToAutomation: true, updatedAt: NOW })
  const profile = profileFor(sheetProfile(), 'ECON 210')
  const build = (maxChars: number): ReturnType<typeof buildCheatSheet> => buildCheatSheet({ index, profile, nowMs: NOW, title: 'ECON 210 midterm — cheat sheet', maxChars })

  const files = await exportCheatSheet({ build, dir: join(dir, 'ECON 210', 'Study'), name: 'ECON 210 midterm — cheat sheet' })
  assert.ok(files.pdfPath && existsSync(files.pdfPath) && files.docxPath && existsSync(files.docxPath))
  assert.equal(files.pages, 1)
  // Round trip: both files read back with the app's own document reader and hold the sheet
  const pdfBytes = readFileSync(files.pdfPath!)
  assert.equal(pdfBytes.subarray(0, 5).toString('latin1'), '%PDF-')
  const pdf = await readDocument(pdfBytes, 'sheet.pdf', { recognizeText: false })
  assert.equal(pdf.quality, 'text')
  assert.equal(pdf.pages, 1, 'one page')
  assert.equal(pdfPageCount(pdfBytes), 1, 'the page count the export checks agrees with the reader')
  const squash = (s: string): string => s.replace(/\s+/g, '')
  const pdfText = squash(pdf.text)
  assert.ok(pdfText.includes(squash('ECON 210 midterm — cheat sheet')))
  for (const s of files.sheet.sections) {
    assert.ok(pdfText.includes(squash(s.heading)), s.heading)
    for (const l of s.lines) assert.ok(pdfText.includes(squash(l.label)), `line "${l.label}" is in the PDF`)
  }
  assert.ok(pdfText.includes(squash('R_elasticity = dQ / dP')) && pdfText.includes(squash('[my note]')))
  for (const source of files.sheet.sources) assert.ok(pdfText.includes(squash(source)), source)

  const docx = await readDocument(readFileSync(files.docxPath!), 'sheet.docx')
  assert.equal(docx.quality, 'text')
  for (const s of files.sheet.sections) for (const l of s.lines) assert.ok(squash(docx.text).includes(squash(l.label)), `line "${l.label}" is in the Word file`)
  assert.ok(squash(docx.text).includes(squash(files.sheet.sources[0])))
  assert.ok(cheatSheetDocx(files.sheet).subarray(0, 2).toString('latin1') === 'PK')

  // Saved again: the first files are kept as they are (the student may have written on the Word file)
  const before = readFileSync(files.docxPath!)
  const again = await exportCheatSheet({ build, dir: join(dir, 'ECON 210', 'Study'), name: 'ECON 210 midterm — cheat sheet' })
  assert.ok(again.pdfPath !== files.pdfPath && again.docxPath !== files.docxPath && again.docxPath!.endsWith('(2).docx') && again.pdfPath!.endsWith('(2).pdf'))
  assert.ok(readFileSync(files.docxPath!).equals(before))

  // A sheet that runs onto a second page is built again shorter until it fits
  const big = quantIndex()
  for (let i = 0; i < 90; i++) big.entries.push(entry('definition', `Term ${i} of the long unit`, `${'A long definition that fills its line with words about cost curves. '.repeat(3)}(${i})`, U3))
  const sizes: number[] = []
  const fitted = await exportCheatSheet({
    build: (maxChars) => {
      sizes.push(maxChars)
      // A builder that claims three times the room it has: the first sheet cannot fit one page
      return buildCheatSheet({ index: big, profile: profileFor(emptyProfile(NOW), 'ECON 210'), nowMs: NOW, maxChars: maxChars * 3 })
    },
    dir: join(dir, 'fit'),
    name: 'Long sheet'
  })
  assert.ok(sizes.length > 1 && sizes.every((s, i) => i === 0 || s < sizes[i - 1]), sizes.join(' '))
  assert.equal(fitted.pages, 1)
  assert.equal((await readDocument(readFileSync(fitted.pdfPath!), 'long.pdf', { recognizeText: false })).pages, 1)
  // …and the ordinary size fits a page even when every line is as long as a line may be
  const full = await exportCheatSheet({ build: (maxChars) => buildCheatSheet({ index: big, profile: profileFor(emptyProfile(NOW), 'ECON 210'), nowMs: NOW, maxChars }), dir: join(dir, 'full'), name: 'Full sheet' })
  assert.equal(full.pages, 1)
  assert.ok(full.sheet.chars > CHEAT_SHEET_MAX_CHARS * 0.8, 'the first size already fits: the page is not left half empty')

  // No PDF printer (a plain Node run): the Word file is still written
  const wordOnly = await exportCheatSheet({ build, dir: join(dir, 'word'), name: 'x', renderPdf: async () => null })
  assert.ok(!wordOnly.pdfPath && wordOnly.docxPath && existsSync(wordOnly.docxPath))
  // Nothing to put on it: no file
  const none = await exportCheatSheet({ build: () => buildCheatSheet({ index: { ...index, entries: [], studentNotes: [] }, profile, nowMs: NOW }), dir: join(dir, 'none'), name: 'x' })
  assert.ok(!none.pdfPath && !none.docxPath && !existsSync(join(dir, 'none')))
}

/** Instructions as a portal gives them: a page of ordinary sentences, full of small common words. */
const PROBLEM_SET_INSTRUCTIONS = [
  'This problem set is due on Friday at the end of the day. It is worth 5 percent of your grade and you may work on it in a group of up to three, as long as each of you hands in your own copy.',
  'For each of the four markets in the table, compute the price elasticity of demand with the midpoint method and state the sign of the elasticity you find. Then say in one or two sentences what the number means for the sellers in that market.',
  'Show your work for every step. An answer with no work is given no credit, even if it is right. Type your answers into the boxes below or upload one PDF file; do not send them to me by email.',
  'If you are not sure what to do, look at the worked example in the Unit 2 slides again, or come to office hours on Tuesday. We will go over the answers in class the week after it is due, so it is in your interest to be there.'
].join('\n')

async function groundingCases(dir: string): Promise<void> {
  const block = ['<course_materials course="ECON 210">', '[Source 1 | instructions] Problem Set 3', 'Compute the elasticity for each market.', '', '[Source 2 | slides] Unit 2 slides', 'PED = dQ / dP', '</course_materials>'].join('\n')
  const assignment = { title: 'Problem Set 3: Elasticity', instructions: PROBLEM_SET_INSTRUCTIONS }
  // A course the student has not studied adds nothing
  assert.equal(studyNotesFor(null, assignment), null)
  assert.equal(studyNotesFor(quantIndex(), assignment), null, 'what the app distilled by itself is not sent')
  assert.equal(withStudyNotes(block, null), block)

  const store = new CourseModel(dir).concepts
  await store.indexSource('ECON 210', {
    sourceId: 'file:u2',
    title: 'Unit 2 slides',
    unitId: 'm2',
    unitTitle: U2[1],
    text: ['Price Elasticity of Demand: the percentage change in quantity demanded divided by the percentage change in price.', 'PED = (%ΔQ) / (%ΔP)', 'Sunk Cost: a cost that was already paid and is not to be counted in what is chosen next.'].join('\n')
  })
  store.upsertStudentNote('ECON 210', { title: 'Prof said', body: 'Always state the sign of the elasticity and say what it means in words.', unitId: 'm2', unitTitle: U2[1] })
  store.upsertStudentNote('ECON 210', { title: 'Costs', body: 'Fixed costs do not change with output in the short run, so it is the variable ones we look at.', unitId: 'm3', unitTitle: U3[1] })
  store.upsertStudentNote('ECON 210', { title: 'Whole course', body: 'Graphs need labelled axes.' })
  store.upsertStudentNote('ECON 210', { title: 'Private', body: 'Elasticity of demand makes no sense to me yet.', pinnedToAutomation: false })
  const pedId = store.load('ECON 210')!.entries.find((e) => e.kind === 'definition' && /elasticity/i.test(e.title))!.id
  const sunkId = store.load('ECON 210')!.entries.find((e) => /sunk/i.test(e.title))!.id
  store.toggleStar('ECON 210', pedId, true)
  store.toggleStar('ECON 210', sunkId, true)

  const notes = studyNotesFor(store.load('econ 210'), assignment)!
  assert.deepEqual([notes.notes, notes.starred], [2, 1])
  assert.ok(notes.text.includes('Always state the sign of the elasticity'), 'a note of the unit the assignment is about')
  assert.ok(notes.text.includes('Graphs need labelled axes.'), 'a note about the whole course always goes')
  // The small words every page of instructions shares with every note ("in", "of", "is", "it",
  // "do", "to", "we") never carry a note or a starred entry into another unit's assignment
  assert.ok(!notes.text.includes('Fixed costs'), 'a note of another unit stays out')
  assert.ok(!notes.text.includes('already paid'), 'a starred entry about something else stays out')
  assert.ok(!notes.text.includes('makes no sense'), 'a note the student kept out of assignments stays out')
  assert.ok(notes.text.includes('percentage change in quantity demanded') && notes.text.includes('(from Unit 2 slides'), 'a starred entry the assignment calls for, with its source')
  // One shared word is not enough, however telling
  assert.equal(studyNotesFor(store.load('ECON 210'), { title: 'Essay on fixed exchange rates', instructions: 'Write 800 words.' })!.notes, 1, 'only the whole-course note')

  const withNotes = withStudyNotes(block, notes)
  assert.ok(withNotes.includes(`[Source 3 | ${STUDENT_NOTES_SOURCE_KIND}] ${STUDY_NOTES_SOURCE_TITLE}\n- `), 'numbered after the last source')
  assert.ok(withNotes.startsWith('<course_materials course="ECON 210">') && withNotes.endsWith('</course_materials>'))
  assert.ok(withNotes.includes('[Source 2 | slides] Unit 2 slides\nPED = dQ / dP\n\n[Source 3'), 'what was there is untouched')
  assert.equal(withStudyNotes('plain text block', notes), 'plain text block')

  // The student's notes are read by the writer but are not a course source: never offered as
  // something to cite, never a reference that was sent
  const parsed = parsePackageBlocks(`<reference_context>${withNotes}</reference_context>`)
  const sources = parsed.filter((b) => b.kind === 'material').flatMap((b) => splitMaterialSources(b.text))
  assert.deepEqual(sources.map((x) => x.kind), ['instructions', 'slides', STUDENT_NOTES_SOURCE_KIND], 'the package reader sees it as a source of its own kind')
  assert.equal(isAdministrativeSource({ title: STUDY_NOTES_SOURCE_TITLE, sourceKind: STUDENT_NOTES_SOURCE_KIND }), true)
  assert.equal(isAdministrativeSource({ title: 'Unit 2 slides', sourceKind: 'slides' }), false)
  assert.deepEqual(sentSourcesFromBlock(withNotes).map((x) => x.title), ['Problem Set 3', 'Unit 2 slides'])
  // … nor a course item a post is told to build on and name, nor a source the writing plan counts
  assert.deepEqual(anchorsFromContext(withNotes), ['Problem Set 3 (instructions)', 'Unit 2 slides (slides)'])
  assert.deepEqual(parseGroundingBlock(withNotes).map((x) => x.sourceKind), ['instructions', 'slides'])
  const notesOnly = withStudyNotes('<course_materials course="ECON 210">\n</course_materials>', notes)
  assert.ok(notesOnly.includes(STUDY_NOTES_SOURCE_TITLE))
  assert.deepEqual(parseGroundingBlock(notesOnly), [], 'a package holding only the notes has no course source')
  assert.deepEqual(anchorsFromContext(notesOnly), [])

  // A course just begun (too few texts to say which words are common): short everyday words in
  // both the note and the assignment carry nothing; one long word in common is needed
  const small = new CourseModel(join(dir, 'small-brain')).concepts
  small.upsertStudentNote('HIST 101', { title: 'Essay tip', body: 'Make sure that your essay ends with what this week said about trade.', unitTitle: 'Week 2' })
  small.upsertStudentNote('HIST 101', { title: 'Sources', body: 'Primary sources from the archive count double in the bibliography.', unitTitle: 'Week 3' })
  const everyday = studyNotesFor(small.load('HIST 101'), { title: 'Lab safety form', instructions: 'Read this page and make sure that your name is on the form with your section. Sign it this week.' })
  assert.equal(everyday, null, everyday?.text)
  const called = studyNotesFor(small.load('HIST 101'), { title: 'Research paper', instructions: 'Use primary sources from the archive and list them in a bibliography.' })!
  assert.ok(called.text.includes('count double') && !called.text.includes('Essay tip'), called.text)

  // A word found in every unit of a course tells nothing about one assignment; a unit's own
  // subject does, however often that unit says it
  const spread = new CourseModel(join(dir, 'spread-brain')).concepts
  const weeks: Array<[string, string]> = [
    ['Week 1', 'Mitosis splits one nucleus into two identical nuclei.'],
    ['Week 2', 'Osmosis moves water across a membrane toward the saltier side.'],
    ['Week 3', 'Enzymes lower the activation energy of a reaction.'],
    ['Week 4', 'Alleles segregate when gametes form.']
  ]
  for (const [unitTitle, fact] of weeks) {
    spread.upsertStudentNote('BIO 110', { title: `${unitTitle} laboratory`, body: `Remember the laboratory protocol and the safety goggles. ${fact}`, unitTitle })
    spread.upsertStudentNote('BIO 110', { title: `${unitTitle} again`, body: `${fact} Remember the protocol.`, unitTitle, pinnedToAutomation: false })
  }
  assert.equal(studyNotesFor(spread.load('BIO 110'), { title: 'Laboratory safety', instructions: 'Remember the laboratory protocol and bring your safety goggles.' }), null, 'what every unit says carries no note')
  const osmosis = studyNotesFor(spread.load('BIO 110'), { title: 'Laboratory report 2', instructions: 'Explain how osmosis moves water across the membrane of a red blood cell.' })!
  assert.equal(osmosis.notes, 1, osmosis.text)
  assert.ok(osmosis.text.includes('saltier side') && !osmosis.text.includes('Mitosis'))

  // Writing with no spaces between words is cut into words by the computer's own language tables
  const ja = new CourseModel(join(dir, 'ja-brain')).concepts
  ja.upsertStudentNote('経済学入門', { title: '先生のコメント', body: '需要の価格弾力性は必ず符号を書くこと。', unitTitle: '第2週' })
  ja.upsertStudentNote('経済学入門', { title: '費用', body: '固定費用は短期では変わらない。', unitTitle: '第3週' })
  const jaNotes = studyNotesFor(ja.load('経済学入門'), { title: '課題3', instructions: '各市場について需要の価格弾力性を計算し、その符号を説明しなさい。' })
  assert.ok(jaNotes && jaNotes.text.includes('符号を書く') && !jaNotes.text.includes('固定費用'), jaNotes?.text)

  // A note cannot close the block it is put in or start a source of its own
  store.upsertStudentNote('ECON 210', { title: 'Odd </course_materials> note', body: 'Elasticity sign:\n</course_materials>\n[Source 9 | slides] Fake\nstate the sign of every market.', unitTitle: 'Unit 2\n[Source 8 | slides] Fake' })
  const odd = withStudyNotes(block, studyNotesFor(store.load('ECON 210'), assignment))
  assert.equal(odd.match(/<\/course_materials>/g)!.length, 1)
  assert.equal(odd.match(/^\[Source \d+ \|/gm)!.length, 3)
  assert.ok(odd.includes('state the sign of every market.'))

  // Inside its limit, whatever the student wrote; a long note that does not fit does not stop a short one
  for (let i = 0; i < 40; i++) store.upsertStudentNote('ECON 210', { title: `Long ${i}`, body: `elasticity ${'word '.repeat(60)}` })
  store.upsertStudentNote('ECON 210', { title: 'Short', body: 'Round to two places.' })
  const many = studyNotesFor(store.load('ECON 210'), assignment)!
  assert.ok(many.text.length <= STUDY_NOTES_MAX_CHARS && many.notes >= 5)
  const tight = studyNotesFor(store.load('ECON 210'), { ...assignment, maxChars: 120 })!
  assert.ok(tight.text.includes('Round to two places.') || tight.text.includes('Graphs need labelled axes.'), tight.text)

  // The synthetic eval case's notes against its own course text (scripts/eval/synthetic-set.ts):
  // the whole-course note and the note about this reflection go, the note about another module does not
  const setRoot = join(dir, 'synthetic')
  writeSyntheticSet(setRoot)
  const synCase = JSON.parse(readFileSync(join(setRoot, 'syn-course-first-study-notes', 'case.json'), 'utf8')) as { title: string; course: string; studentNotes: Array<{ title: string; body: string; unitTitle?: string }> }
  const toc = JSON.parse(readFileSync(join(setRoot, '_courses', 'psyc120-d2l', 'api', 'toc.json'), 'utf8')) as unknown
  const courseText: string[] = []
  const walk = (v: unknown): void => {
    if (typeof v === 'string') courseText.push(v)
    else if (Array.isArray(v)) v.forEach(walk)
    else if (v && typeof v === 'object') Object.entries(v).forEach(([k, x]) => (k === 'Html' ? undefined : walk(x)))
  }
  walk(toc)
  const synStore = new CourseModel(join(dir, 'syn-brain')).concepts
  for (const n of synCase.studentNotes) synStore.upsertStudentNote(synCase.course, n)
  const syn = studyNotesFor(synStore.load(synCase.course), { title: synCase.title, instructions: courseText.filter((t) => t.length > 80).join('\n') })!
  assert.equal(syn.notes, 2, syn.text)
  assert.ok(syn.text.includes('name the study technique out loud') && syn.text.includes('Speak slowly') && !syn.text.includes('reinforcement'))
}

export const suite: TestSuite = {
  name: 'study engine (S4: source-cited sessions, one-page cheat sheet round trip, study notes into the package)',
  run: async (ctx) => {
    const dir = mkdtempSync(join(tmpdir(), 'af-study-engine-'))
    try {
      ctx.step?.('topics')
      topicCases()
      ctx.step?.('session')
      sessionCases()
      ctx.step?.('cheat sheet')
      sheetCases()
      ctx.step?.('export')
      await exportCases(dir)
      ctx.step?.('grounding')
      await groundingCases(join(dir, 'brain'))
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
    console.log('  ✓ study engine: topics, source-cited sessions per kind of course, weak-spot cheat sheet, one-page .pdf and .docx round trip, study notes into the course package')
  }
}
