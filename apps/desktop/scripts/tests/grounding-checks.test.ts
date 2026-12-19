/**
 * Two deterministic checks on what reached the writer (a Review First deck once passed "ground"
 * and "write" with only the instructions and the syllabus packed, and an invented reference that a
 * syllabus reading-list line made look verified):
 *  1. ground: a course item the instructions name must be in the package (fail when missing, warn
 *     when only in part); a deliverable whose package holds no course material at all warns.
 *  2. write: a reference is verified only when it matches a source that was SENT to the writer, by
 *     that source's own identity; its outcomes are counted (verified / title mismatch / no sent source).
 * Invented course, names and titles only; a temp folder for the store; zero network/API use.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import type { AssignmentRef, CourseNode, CourseSource, CourseSourceContext, CourseTree, DocumentText } from '../../electron/services/autofill/portal/course/course-source'
import { selectForAssignment } from '../../electron/services/autofill/portal/course/course-select'
import { CourseSnapshotStore } from '../../electron/services/autofill/portal/course/course-snapshot-store'
import { gatherCourseFirstContext } from '../../electron/services/autofill/portal/course/course-first-grounding'
import {
  applyReferenceCheck,
  checkReferences,
  sentSourcesFromBlock,
  SOURCE_HEAD_CHARS,
  TITLE_MISMATCH_STEP_PREFIX,
  UNVERIFIED_SOURCES_STEP_PREFIX,
  writeDeliverableFiles,
  type DeliverableBlueprint
} from '../../electron/services/autofill/portal/deliver/deliverable-engine'
import { buildResearchBlock } from '../../electron/services/autofill/portal/writing/outside-research'
import { buildTaskScorecard, type ScorecardStage, type TaskRunEvidence, type TaskScorecard } from '../../electron/services/autofill/quality/scorecard'
import type { TestSuite } from './suites'

const ORIGIN = 'https://lms.example.edu'
const COURSE_URL = `${ORIGIN}/course/700/home`
const COURSE = 'MARS 210 Harbour Studies'
const T0 = Date.UTC(2026, 10, 1)

const line = (card: TaskScorecard, stage: ScorecardStage) => card.lines.find((l) => l.stage === stage)!

function n(p: Partial<CourseNode> & Pick<CourseNode, 'id' | 'kind' | 'title'>): CourseNode {
  return { parentId: null, order: 0, readable: p.kind === 'file', ...p }
}

function doc(text: string, extra: Partial<DocumentText> = {}): DocumentText {
  return { text, quality: 'text', kind: 'pdf', byteLength: text.length, ...extra }
}

const FINAL_INSTRUCTIONS =
  'Final Presentation: prepare ten slides on advice given to small ports. Build your argument on the ' +
  'reading Harbour Harm and the Tide Ledger and use the Tide Data Portal for one figure. Include a ' +
  'references slide in APA style.'

function tree(opts: { withMaterial?: boolean } = {}): CourseTree {
  const withMaterial = opts.withMaterial ?? true
  const nodes: CourseNode[] = [
    n({ id: 'module:start', kind: 'module', title: 'Start Here' }),
    n({ id: 'file:syllabus', parentId: 'module:start', kind: 'file', title: 'Course Syllabus', order: 0 }),
    n({ id: 'module:w12', kind: 'module', title: 'Week 12: Final Project', order: 1 }),
    n({
      id: 'assignment:final',
      parentId: 'module:w12',
      kind: 'assignment',
      title: 'Final Presentation',
      readable: false,
      url: `${ORIGIN}/dropbox/view?db=40&ou=700`,
      description: withMaterial ? FINAL_INSTRUCTIONS : 'Final Presentation: prepare ten slides on advice given to small ports, as covered in class.'
    })
  ]
  if (withMaterial) {
    nodes.push(
      n({ id: 'file:dock', parentId: 'module:w12', kind: 'file', title: 'Dock Wages Overview', order: 1 }),
      n({ id: 'link:tides', parentId: 'module:w12', kind: 'link', title: 'Tide Data Portal', order: 2, url: 'https://data.example.org/tides', readable: false }),
      n({ id: 'module:lib', kind: 'module', title: 'Readings Library', order: 2 }),
      n({ id: 'file:harbour', parentId: 'module:lib', kind: 'file', title: 'Harbour Harm and the Tide Ledger – Quillfeather' }),
      n({ id: 'file:other', parentId: 'module:lib', kind: 'file', title: 'Saltmarsh Commons', order: 1 })
    )
  }
  return { version: 1, sourceId: 'fake', courseName: COURSE, courseUrl: COURSE_URL, readAt: T0, nodes }
}

const assignment: AssignmentRef = {
  title: 'Final Presentation',
  url: `${ORIGIN}/dropbox/view?db=40&ou=700&isprv=0`,
  pageText: 'Final Presentation. Submit your slides here.',
  isDeliverable: true
}

const SYLLABUS_TEXT =
  'MARS 210 Harbour Studies. Instructor office hours Tuesday. Course description: how small ports are advised and governed. ' +
  'Grading: participation 10%, reflections 30%, final presentation 60%. Policies: late work loses ten percent a day. ' +
  'Accessibility and academic honesty statements apply to all work. Weekly schedule: Week 1 ports and people; Week 2 tides; ' +
  'Week 3 wages; Week 4 commons; Week 5 regulation. '.repeat(2) +
  'Reading list: Harbour Harm – Quillfeather; Saltmarsh Commons – Brightwater.'

const HARBOUR_TEXT = 'Harbour Harm and the Case for a Tide Ledger Analysis\nTovah Quillfeather\n\nAbstract. Small ports keep a tide ledger of advice given to boat owners. '

function fakeSource(docs: Record<string, DocumentText | null>, treeOf: () => CourseTree): CourseSource {
  return {
    id: 'fake',
    canServe: (u) => u.startsWith(ORIGIN),
    listCourse: async () => treeOf(),
    readItem: async (_t, node) => (docs[node.id] ? { nodeId: node.id, doc: docs[node.id]! } : null)
  }
}

function ctx(): CourseSourceContext {
  return {
    fetch: {
      get: async () => {
        throw new Error('no network in tests')
      }
    },
    readDocument: async () => ({ text: '', quality: 'empty', kind: 'unknown', byteLength: 0 }),
    signal: new AbortController().signal
  }
}

// ── Check 1: what the instructions name, and whether it reached the writer ─────────────────────

function selectionNamesCase(): void {
  const sel = selectForAssignment(tree(), assignment)
  const named = sel.named.map((x) => x.nodeId)
  assert.deepEqual(named, ['link:tides', 'file:harbour'], 'the reading named by part of its listed title and the named link, in tree order')
  assert.ok(!named.includes('assignment:final'), 'the assignment’s own item is not named material')
  assert.ok(!named.includes('file:other'), 'a reading only the syllabus lists is not named')
  assert.equal(sel.named.find((x) => x.nodeId === 'link:tides')!.href, 'https://data.example.org/tides')
  assert.match(sel.named.find((x) => x.nodeId === 'file:harbour')!.why, /by title/)
  // Reporting the named items does not change the picks
  assert.ok(sel.picks.some((p) => p.nodeId === 'file:harbour' && p.role === 'named'))
  // Named by author and year
  const ay = selectForAssignment(
    { ...tree(), nodes: [...tree().nodes, n({ id: 'file:ay', parentId: 'module:lib', kind: 'file', title: 'Brightwater 2019 Tidal Rights', order: 3 })] },
    { ...assignment, pageText: 'Compare your plan with Brightwater (2019).' }
  )
  assert.ok(ay.named.some((x) => x.nodeId === 'file:ay' && /Brightwater \(2019\)/.test(x.why)))
}

async function gatherNamedCases(dir: string): Promise<void> {
  const course = { name: COURSE, courseUrl: COURSE_URL }
  const base = { 'file:syllabus': doc(SYLLABUS_TEXT), 'file:dock': doc('Dock wages rose when ports kept open ledgers of advice.') }

  // Everything named is read and packed whole
  {
    const r = await gatherCourseFirstContext({
      course,
      assignment,
      sources: [fakeSource({ ...base, 'file:harbour': doc(HARBOUR_TEXT) }, tree)],
      ctx: ctx(),
      store: new CourseSnapshotStore(join(dir, 'whole')),
      now: () => T0 + 1000,
      readOutside: async () => ({ title: 'Tide Data Portal', text: 'Tide heights at three invented ports, 2010–2025, in metres.', how: 'text' })
    })
    assert.ok(r)
    assert.deepEqual(r.named.map((x) => `${x.title}|${x.presence}`), ['Tide Data Portal|whole', 'Harbour Harm and the Tide Ledger – Quillfeather|whole'])
    assert.equal(r.materialSources, 3, 'named reading, unit reading and the outside page are material; instructions and syllabus are not')
  }

  // A named reading that is a scan with no text, and a named link that cannot be read: not in the package
  {
    const r = await gatherCourseFirstContext({
      course,
      assignment,
      sources: [fakeSource({ ...base, 'file:harbour': doc('', { quality: 'scanned', imagePages: 4 }) }, tree)],
      ctx: ctx(),
      store: new CourseSnapshotStore(join(dir, 'none')),
      now: () => T0 + 1000,
      readOutside: async () => null
    })
    assert.ok(r)
    const harbour = r.named.find((x) => x.title.startsWith('Harbour Harm'))!
    assert.equal(harbour.presence, 'none')
    assert.match(harbour.why || '', /scanned pages with no recognised text/)
    const tides = r.named.find((x) => x.title === 'Tide Data Portal')!
    assert.equal(tides.presence, 'none')
    assert.match(tides.why || '', /could not be read/)
    assert.equal(r.materialSources, 1, 'only the unit reading is material')
  }

  // A named reading larger than what is left of the budget: given in part
  {
    const long = `${HARBOUR_TEXT}${'Ledgers record who advised whom and when, and what the tide was doing at the time. '.repeat(400)}`
    const r = await gatherCourseFirstContext({
      course,
      assignment,
      sources: [fakeSource({ ...base, 'file:harbour': doc(long) }, tree)],
      ctx: ctx(),
      store: new CourseSnapshotStore(join(dir, 'part')),
      now: () => T0 + 1000,
      budgetChars: 9_000
    })
    assert.ok(r)
    assert.equal(r.named.find((x) => x.title.startsWith('Harbour Harm'))!.presence, 'part')
    assert.equal(r.named.find((x) => x.title === 'Tide Data Portal')!.presence, 'none', 'no outside reader on this path')
  }

  // Instructions and syllabus only: no course material in the package
  {
    const r = await gatherCourseFirstContext({
      course,
      assignment,
      sources: [fakeSource(base, () => tree({ withMaterial: false }))],
      ctx: ctx(),
      store: new CourseSnapshotStore(join(dir, 'bare')),
      now: () => T0 + 1000
    })
    assert.ok(r)
    assert.deepEqual(r.packed.map((s) => s.role), ['instructions', 'syllabus'])
    assert.equal(r.materialSources, 0)
    assert.deepEqual(r.named, [])
  }
}

function run(over: Partial<TaskRunEvidence>): TaskRunEvidence {
  return {
    title: 'Final Presentation',
    course: COURSE,
    dueLabel: 'Fri 11:59 PM',
    completionMode: 'fill-and-review',
    finalStatus: 'ready-review',
    filledCount: 2,
    totalFields: 2,
    events: [],
    deliverable: { kind: 'presentation', files: [{ label: 'Slide Deck (.pptx)' }, { label: 'Teleprompter Script (.md)' }], humanSteps: [] },
    integrity: { checkedAt: 0, checked: 30, findings: [] },
    ...over
  }
}

const built = { event: 'deliverable_built', kind: 'presentation', files: ['Slide Deck (.pptx)', 'Teleprompter Script (.md)'] }
const packedBare = [
  { title: 'Final Presentation (instructions)', role: 'instructions', chars: 400, whole: true },
  { title: 'Course Syllabus', role: 'syllabus', chars: 900, whole: true }
]
const twoSources = [
  { title: 'Final Presentation (instructions)', sourceKind: 'instructions' },
  { title: 'Course Syllabus', sourceKind: 'syllabus' }
]

function groundScoreCases(): void {
  // A named item missing from the package → FAIL, bucket A, naming the item and why
  const missing = buildTaskScorecard(
    run({
      groundingSources: twoSources,
      events: [
        {
          event: 'course_first',
          used: true,
          packed: packedBare,
          materialSources: 0,
          named: [{ title: 'Harbour Harm and the Tide Ledger – Quillfeather', presence: 'none', why: 'scanned pages with no recognised text' }]
        },
        built
      ]
    })
  )
  assert.equal(line(missing, 'ground').result, 'fail')
  assert.equal(line(missing, 'ground').bucket, 'A')
  assert.match(line(missing, 'ground').reason, /the instructions name “Harbour Harm and the Tide Ledger – Quillfeather”, but it did not reach the writer \(scanned pages with no recognised text\)/)
  assert.match(line(missing, 'ground').reason, /only the instructions and the syllabus reached the writer/)
  assert.equal(missing.verdict, 'fail')

  // In part → WARN
  const part = buildTaskScorecard(
    run({
      groundingSources: [...twoSources, { title: 'Harbour Harm and the Tide Ledger – Quillfeather', sourceKind: 'reading' }],
      events: [{ event: 'course_first', used: true, packed: packedBare, materialSources: 1, named: [{ title: 'Harbour Harm and the Tide Ledger – Quillfeather', presence: 'part' }] }, built]
    })
  )
  assert.equal(line(part, 'ground').result, 'warn')
  assert.match(line(part, 'ground').reason, /reached the writer only in part/)

  // Whole, with material → the source-count line is unchanged
  const whole = buildTaskScorecard(
    run({
      groundingSources: [...twoSources, { title: 'Harbour Harm and the Tide Ledger – Quillfeather', sourceKind: 'reading' }],
      events: [{ event: 'course_first', used: true, packed: packedBare, materialSources: 1, named: [{ title: 'Harbour Harm and the Tide Ledger – Quillfeather', presence: 'whole' }] }, built]
    })
  )
  assert.equal(line(whole, 'ground').result, 'pass')
  assert.match(line(whole, 'ground').reason, /^3 course sources/)

  // A named item the course holds no text for is not judged
  const noText = buildTaskScorecard(
    run({ groundingSources: [...twoSources, { title: 'Dock Wages', sourceKind: 'reading' }], events: [{ event: 'course_first', used: true, packed: packedBare, materialSources: 1, named: [{ title: 'Midterm Review', presence: 'no-text', why: 'the course holds no text for it' }] }, built] })
  )
  assert.equal(line(noText, 'ground').result, 'pass')

  // Deliverable with only instruction-type sources → WARN (structural: roles, not wording)
  const bare = buildTaskScorecard(run({ groundingSources: twoSources, events: [{ event: 'course_first', used: true, packed: packedBare, materialSources: 0, named: [] }, built] }))
  assert.equal(line(bare, 'ground').result, 'warn')
  assert.equal(line(bare, 'ground').reason, 'only the instructions and the syllabus reached the writer — no readings, slides or other course material; 2 course sources ("Final Presentation (instructions)", "Course Syllabus")')

  // Not a deliverable (a form with a lookup) → the material check does not apply
  const form = buildTaskScorecard(
    run({ deliverable: null, integrity: null, filledCount: 1, totalFields: 1, events: [{ event: 'course_first', used: true, packed: packedBare, materialSources: 0, named: [] }, { event: 'grounding', sources: twoSources }, { event: 'field_fill', ok: true, label: 'Q1' }] })
  )
  assert.equal(line(form, 'ground').result, 'pass')

  // Click-navigation fallback (no course-first report), or a course-first package that was not used:
  // the named-item check is n/a, never a fail
  const fallback = buildTaskScorecard(run({ groundingSources: twoSources, events: [built] }))
  assert.equal(line(fallback, 'ground').result, 'pass')
  const unused = buildTaskScorecard(run({ groundingSources: twoSources, events: [{ event: 'course_first', used: false, packed: [], materialSources: 0, named: [{ title: 'X Y', presence: 'none', why: 'w' }] }, built] }))
  assert.equal(line(unused, 'ground').result, 'pass')
  const older = buildTaskScorecard(run({ groundingSources: twoSources, events: [{ event: 'course_first', packed: packedBare, left: 0 }, built] }))
  assert.equal(line(older, 'ground').result, 'pass', 'an event without the named report is not judged')
}

// ── Check 2: a reference must match a source that was actually sent ─────────────────────────────

const INVENTED_REF = 'Quillfeather, T. (2022). Harbour Harm and the Ethics of Port Advice. In Course Syllabus.'

function block(sources: Array<{ kind: string; title: string; body: string }>): string {
  return [`<course_materials course="${COURSE}">`, sources.map((s, i) => `[Source ${i + 1} | ${s.kind}] ${s.title}\n${s.body}`).join('\n\n'), '</course_materials>'].join('\n')
}

const INSTRUCTIONS_SRC = { kind: 'instructions', title: 'Final Presentation (instructions)', body: FINAL_INSTRUCTIONS }
const SYLLABUS_SRC = { kind: 'syllabus', title: 'Course Syllabus', body: SYLLABUS_TEXT }
const READING_SRC = { kind: 'reading', title: 'Harbour Harm – Quillfeather', body: `[[page 1]]\n${HARBOUR_TEXT}` }

function referenceCases(): void {
  // 1. Instructions + a syllabus whose reading list has "Harbour Harm – Quillfeather": no sent source
  const withSyllabus = sentSourcesFromBlock(block([INSTRUCTIONS_SRC, SYLLABUS_SRC]))
  assert.deepEqual(withSyllabus.map((s) => `${s.kind}|${s.title}|${s.head === undefined ? 'title-only' : 'head'}`), [
    'instructions|Final Presentation (instructions)|title-only',
    'syllabus|Course Syllabus|title-only'
  ])
  assert.deepEqual(checkReferences([INVENTED_REF], withSyllabus), [{ citation: INVENTED_REF, outcome: 'no-sent-source' }])

  // 2. The real reading packed (its head: "Harbour Harm and the Case for a Tide Ledger Analysis / Tovah
  //    Quillfeather"). The author matches; of the reference's five title words (harbour, harm,
  //    ethics, port, advice) only "Harbour Harm" are the reading's — 2 of 5, under the 3 (60%) the
  //    rule needs with an author match — so the title does not match the source it seems to cite.
  //    The listing "Harbour Harm – Quillfeather" carries the author, so it cannot pass on rule 2.
  const withReading = sentSourcesFromBlock(block([INSTRUCTIONS_SRC, SYLLABUS_SRC, READING_SRC]))
  assert.ok(withReading[2].head!.startsWith('Harbour Harm and the Case for a Tide Ledger Analysis Tovah Quillfeather'), 'the head is the start of the reading’s own text')
  assert.deepEqual(checkReferences([INVENTED_REF], withReading), [{ citation: INVENTED_REF, outcome: 'title-mismatch', source: 'Harbour Harm – Quillfeather' }])

  // 3. A correct reference to the packed reading
  const correct = 'Quillfeather, T. (2021). Harbour Harm and the Case for a Tide Ledger Analysis. Course reading, MARS 210.'
  assert.deepEqual(checkReferences([correct], withReading), [{ citation: correct, outcome: 'verified', source: 'Harbour Harm – Quillfeather' }])

  // 4. Retrieved research records: by DOI (title garbled), by exact title (no author)
  const research = buildResearchBlock(
    [
      {
        title: 'Tidal Commons and Port Governance',
        publisher: 'Journal of Invented Harbours',
        year: '2020',
        url: 'https://doi.org/10.5555/jih.2020.014',
        facts: ['Ports with shared ledgers settled fewer disputes.'],
        citation: 'Marlowe, E., & Penhaligon, R. (2020). Tidal Commons and Port Governance. Journal of Invented Harbours. https://doi.org/10.5555/jih.2020.014'
      },
      {
        title: 'Small Port Advisory Services Review',
        publisher: 'Coastal Agency',
        year: '2023',
        url: 'https://coast.example.gov/review',
        facts: ['Advice desks opened in 12 ports.'],
        citation: 'Coastal Agency. (2023). Small Port Advisory Services Review. https://coast.example.gov/review'
      }
    ],
    'open'
  )
  const sent = sentSourcesFromBlock(`${research}\n\n${block([INSTRUCTIONS_SRC, SYLLABUS_SRC])}`)
  const records = sent.filter((s) => s.origin === 'research')
  assert.equal(records.length, 2)
  assert.equal(records[0].doi, '10.5555/jih.2020.014')
  assert.match(records[0].authors || '', /Marlowe, E\., & Penhaligon/)
  const byDoi = 'Marlowe, E. (2020). Commons of the tide. https://doi.org/10.5555/JIH.2020.014.'
  const byTitle = 'Coastal Agency. (2023). Small Port Advisory Services Review. https://coast.example.gov/review'
  const byTitleNoAuthor = 'Small Port Advisory Services Review. (2023). Coastal Agency.'
  const byTitleOnly = '“Tidal Commons and Port Governance.” Journal of Invented Harbours, 2020.'
  const garbled = 'Marlowe, E. (2020). Commons of the tide. Journal of Invented Harbours.'
  assert.deepEqual(
    checkReferences([byDoi, byTitle, byTitleNoAuthor, byTitleOnly, garbled], sent).map((v) => v.outcome),
    ['verified', 'verified', 'verified', 'verified', 'title-mismatch']
  )

  // A name in a reading's own bibliography (past its head) does not verify a reference to that work
  const longReading = {
    kind: 'reading',
    title: 'Harbour Harm – Quillfeather',
    body: `${HARBOUR_TEXT}${'Ledgers record who advised whom and when. '.repeat(40)}\nReferences\nBrightwater, S. (2019). Saltmarsh Commons and the Right to Moor. Coastal Press.`
  }
  const bib = sentSourcesFromBlock(block([INSTRUCTIONS_SRC, longReading]))
  assert.ok(bib[1].head!.length <= SOURCE_HEAD_CHARS)
  assert.equal(checkReferences(['Brightwater, S. (2019). Saltmarsh Commons and the Right to Moor. Coastal Press.'], bib)[0].outcome, 'no-sent-source')
  // A post board is known by its title: a book a post mentions is not that board
  const board = sentSourcesFromBlock(block([{ kind: 'board', title: 'Week 12 Question Board', body: 'Ana: I liked Saltmarsh Commons and the Right to Moor by Brightwater (2019).' }]))
  assert.equal(checkReferences(['Brightwater, S. (2019). Saltmarsh Commons and the Right to Moor.'], board)[0].outcome, 'no-sent-source')

  // A course document named mostly by numbers, cited title-first with no author: the numbers are
  // part of the name (regression: two eval cases lost their syllabus reference)
  const numbered = sentSourcesFromBlock(
    block([INSTRUCTIONS_SRC, { kind: 'syllabus', title: '000 MARS 210 Syllabus 2031 REVISED', body: SYLLABUS_TEXT }, { kind: 'syllabus', title: 'MARS_HARB 361 Syllabus Fall 2031', body: SYLLABUS_TEXT }])
  )
  assert.deepEqual(
    checkReferences(
      [
        '000 MARS 210 Syllabus 2031 REVISED. Course document.',
        'MARS_HARB 361 Syllabus Fall 2031. Course document.',
        // nothing in the title's place: the words before the year are the title
        'MARS 210 Syllabus. (2031).',
        // a different course's syllabus is not this one
        'MARS 480 Syllabus. (2031).',
        // two surnames and nothing else name no document
        'Mars, H., & Syllabus, K. (2031).'
      ],
      numbered
    ).map((v) => v.outcome),
    ['verified', 'verified', 'verified', 'no-sent-source', 'no-sent-source']
  )
}

function referenceFlowCases(dir: string): void {
  const bp: DeliverableBlueprint = {
    title: 'Port Advice',
    subtitle: 'Final presentation',
    kind: 'presentation',
    slides: [{ heading: 'Ledgers', bullets: ['Ports that keep a tide ledger give better advice'], speakerNotes: 'Ledgers make advice traceable.', layout: 'bullets' }],
    sections: [],
    citations: ['Quillfeather, T. (2021). Harbour Harm and the Case for a Tide Ledger Analysis. Course reading.', INVENTED_REF, 'Okonjo, P. (2018). Ports Without Pilots. Harbour Review.'],
    humanStepsRemaining: ['Upload the slides.']
  }
  const checked = applyReferenceCheck(bp, {
    texts: [FINAL_INSTRUCTIONS],
    sourceTitles: [],
    courseContextBlock: block([INSTRUCTIONS_SRC, SYLLABUS_SRC, READING_SRC])
  })
  assert.deepEqual(checked.citations, [bp.citations[0]])
  assert.ok(checked.humanStepsRemaining[0].startsWith(UNVERIFIED_SOURCES_STEP_PREFIX) && checked.humanStepsRemaining[0].includes('Okonjo'))
  assert.ok(checked.humanStepsRemaining[1].startsWith(TITLE_MISMATCH_STEP_PREFIX))
  assert.ok(checked.humanStepsRemaining[1].includes('(your course has “Harbour Harm – Quillfeather”)'))
  const summary = writeDeliverableFiles(checked, COURSE, dir)
  assert.deepEqual(summary.references, { verified: 1, titleMismatch: 1, noSentSource: 1 })
  // A later Refine without the material: references the first check matched stay; new ones are
  // judged; what the first check moved out stays listed and counted
  const added = 'Penrose, L. (2017). Lighthouse Keepers and Their Logs.'
  const refined = applyReferenceCheck({ ...checked, citations: [...checked.citations, added] }, { texts: [], sourceTitles: [], alreadyVerified: checked.citations })
  assert.deepEqual(refined.citations, [bp.citations[0]])
  assert.deepEqual(refined.referenceCheck!.noSentSource, [bp.citations[2], added])
  assert.equal(refined.referenceCheck!.titleMismatch.length, 1)

  // The scorecard: coverage 12/12 no longer hides a title mismatch (write FAILS, bucket B)
  const card = buildTaskScorecard(
    run({
      groundingSources: [...twoSources, { title: 'Harbour Harm – Quillfeather', sourceKind: 'reading' }],
      deliverable: { kind: 'presentation', files: summary.files, humanSteps: summary.humanSteps, references: summary.references },
      specCoverage: { covered: 12, total: 12, missing: [] }
    })
  )
  assert.equal(line(card, 'write').result, 'fail')
  assert.equal(line(card, 'write').bucket, 'B')
  assert.match(line(card, 'write').reason, /^covers 12\/12 requirements; 1 cited source with a title that does not match the course source it seems to cite and 1 cited source not matching any source sent to the writer/)
  // Only references with no sent source: WARN
  const warnOnly = buildTaskScorecard(run({ groundingSources: twoSources, deliverable: { kind: 'presentation', files: summary.files, humanSteps: [], references: { verified: 2, titleMismatch: 0, noSentSource: 1 } }, specCoverage: { covered: 12, total: 12, missing: [] } }))
  assert.equal(line(warnOnly, 'write').result, 'warn')
  // All verified: PASS with the count
  const clean = buildTaskScorecard(run({ groundingSources: twoSources, deliverable: { kind: 'presentation', files: summary.files, humanSteps: [], references: { verified: 3, titleMismatch: 0, noSentSource: 0 } }, specCoverage: { covered: 12, total: 12, missing: [] } }))
  assert.equal(line(clean, 'write').result, 'pass')
  assert.match(line(clean, 'write').reason, /3 references match a source sent to the writer/)
}

/**
 * The live run that passed: course-first packed the instructions and the syllabus only; coverage
 * 12/12; the deck cited an invented title for an author named only in the syllabus reading list.
 */
function liveRunReplayCase(): void {
  const evidence = {
    texts: [FINAL_INSTRUCTIONS],
    sourceTitles: [],
    courseContextBlock: block([INSTRUCTIONS_SRC, SYLLABUS_SRC])
  }
  const checked = applyReferenceCheck(
    { title: 'Port Advice', subtitle: '', kind: 'presentation', slides: [], sections: [], citations: [INVENTED_REF], humanStepsRemaining: [] },
    evidence
  )
  assert.deepEqual(checked.citations, [], 'the invented reference is not verified by the syllabus reading list')
  const card = buildTaskScorecard(
    run({
      groundingSources: twoSources,
      events: [{ event: 'course_first', used: true, packed: packedBare, materialSources: 0, named: [] }, built, { event: 'spec_coverage', covered: 12, total: 12, missing: [] }],
      deliverable: { kind: 'presentation', files: [{ label: 'Slide Deck (.pptx)' }], humanSteps: checked.humanStepsRemaining, references: { verified: 0, titleMismatch: 0, noSentSource: 1 } }
    })
  )
  assert.equal(line(card, 'ground').result, 'warn')
  assert.match(line(card, 'ground').reason, /^only the instructions and the syllabus reached the writer/)
  assert.equal(line(card, 'write').result, 'warn')
  assert.match(line(card, 'write').reason, /1 cited source not matching any source sent to the writer/)
  assert.notEqual(card.verdict, 'pass')
}

export const suite: TestSuite = {
  name: 'grounding checks (named material reached the writer; references match sent sources)',
  run: async (sctx) => {
    const dir = mkdtempSync(join(tmpdir(), 'grounding-checks-test-'))
    try {
      sctx.step?.('selection reports what the instructions name')
      selectionNamesCase()
      sctx.step?.('course-first package: named presence and material count')
      await gatherNamedCases(dir)
      sctx.step?.('scorecard ground stage')
      groundScoreCases()
      sctx.step?.('references against sent sources')
      referenceCases()
      referenceFlowCases(join(dir, 'out'))
      liveRunReplayCase()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
}
