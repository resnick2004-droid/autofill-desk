/**
 * Course-span grounding: a prompt about the WHOLE course ("biggest takeaway from this course") must be
 * grounded in lecture/reading material spread across the term — not the syllabus and to-do lists —
 * and the post must be steered to cite those, with the specificity check ignoring admin pages.
 * Synthetic, generic fixtures (Canvas-style module links, D2L-style script TOC, Blackboard-style
 * folders); pure functions only — zero network/API use.
 */
import assert from 'node:assert/strict'
import {
  assessCourseSpanCoverage,
  createCourseSpanNavPlanner,
  detectCourseWideScope,
  isAdministrativeSource,
  isThinLectureShell,
  orderCourseSpanSnippets,
  pickSpreadUnits,
  rankCourseSpanNavEntries,
  selectCourseSpanLinks,
  unitNumberOf
} from '../../electron/services/autofill/portal/course/course-span'
import { assessAssignmentContextNeed, linkedDocTitle } from '../../electron/services/autofill/portal/fallback/reactive-grounding'
import { detectOpenWritingTask } from '../../electron/services/autofill/portal/writing/open-writing'
import {
  buildWritingRequirementsContext,
  checkWritingSpecificity,
  existingSubjectFrom,
  writingLengthTarget,
  type GroundedSourceText,
  type WritingPlan
} from '../../electron/services/autofill/portal/writing/writing-coverage'
import type { TestSuite } from './suites'

const ORIGIN = 'https://lms.example.edu'

function scopeCases(): void {
  const wide = [
    'Answer the question of the week: What was your biggest takeaway from this course?',
    'Reflect on what you have learned throughout the semester.',
    'Choose two concepts we have covered and explain how they connect.',
    'Looking back on the class, which idea changed how you think?',
    'What topic from this term did you find most useful, and why?',
    'End-of-semester reflection: describe your growth.'
  ]
  for (const t of wide) assert.equal(detectCourseWideScope(t).courseWide, true, `course-wide: ${t}`)
  const narrow = [
    'Read Chapter 4 and explain the multiplier effect in your own words.',
    'In this course we use APA style. Discuss the Week 7 reading on carrying capacity.',
    'Summarize the article and respond to two classmates.',
    'Upload your final project slides here.',
    'What surprised you most in this unit, and how does it connect to coral bleaching?'
  ]
  for (const t of narrow) assert.equal(detectCourseWideScope(t).courseWide, false, `not course-wide: ${t}`)
}

function adminCases(): void {
  const admin: Array<{ title: string; sourceKind?: string; excerpt?: string }> = [
    { title: 'BIOL 210 Spring Syllabus', sourceKind: 'syllabus' },
    { title: 'Week 16 To-Do List', sourceKind: 'reading' },
    { title: 'Final Project Instructions Google Doc', sourceKind: 'reading' },
    { title: 'Week 16: Lecture Video and Project Guidelines', sourceKind: 'transcript' },
    { title: 'Course Announcements', sourceKind: 'reading' },
    { title: 'Discussion Rubric', sourceKind: 'rubric' },
    { title: 'Week 3', sourceKind: 'reading', excerpt: 'Week 3 Checklist / 2 of 5 items complete / Read Chapter 3' },
    { title: 'Course Policies', sourceKind: 'page' },
    { title: 'Late Work Policy', sourceKind: 'page' }
  ]
  for (const s of admin) assert.equal(isAdministrativeSource(s), true, `admin: ${s.title}`)
  const content: Array<{ title: string; sourceKind?: string; excerpt?: string }> = [
    { title: 'Week 1 Lecture Video and Slides: Introduction', sourceKind: 'slides' },
    // Topic words that are also admin words must not hide a lecture ("policy" in economics/government)
    { title: 'Week 11: Monetary Policy', sourceKind: 'lecture' },
    { title: 'Unit 4 - Public Policy and Health', sourceKind: 'page' },
    { title: 'Chapter 4 Reading: Market Structures', sourceKind: 'reading' },
    { title: 'Week 3 Lecture: Grading Systems in Wine Regions', sourceKind: 'reading' },
    { title: 'Module 5 Slides.pptx', sourceKind: 'slides' },
    { title: 'Coral Reef Food Webs', sourceKind: 'transcript' }
  ]
  for (const s of content) assert.equal(isAdministrativeSource(s), false, `content: ${s.title}`)
  assert.equal(unitNumberOf('Week 7: Carrying Capacity'), 7)
  assert.equal(unitNumberOf('Ch. 12 Notes'), 12)
  assert.equal(unitNumberOf('Coral Reef Food Webs'), null)
}

function snip(title: string, sourceKind: 'syllabus' | 'reading' | 'slides' | 'transcript', excerpt = 'x'.repeat(600)) {
  return { title, sourceKind, excerpt }
}

function coverageCases(): void {
  // The failure seen live: syllabus + to-do lists + two early lecture pages → not enough for a course-wide prompt
  const thin = [
    snip('BIOL 210 Syllabus', 'syllabus'),
    snip('Week 16 To-Do List', 'reading'),
    snip('Week 2 To-Do List', 'reading'),
    snip('Week 1 Lecture: Introduction to Marine Ecology', 'slides'),
    snip('Week 2 Lecture: Ocean Zones', 'slides'),
    snip('Final Project Instructions', 'reading')
  ]
  const a = assessCourseSpanCoverage(thin)
  assert.equal(a.sufficient, false, a.reason)
  assert.deepEqual(a.units, [], 'short lecture pages do not cover their week')
  assert.deepEqual(a.thinUnits, [1, 2])
  assert.equal(a.adminCount, 4)
  // Five short lecture-page shells (live: ~700 chars each around a video + linked deck) are not enough
  const shells = [...thin, snip('Week 4 Lecture Video and Slides', 'slides'), snip('Week 5 Lecture Video and Slides', 'slides'), snip('Week 6 Lecture Video and Slides', 'slides')]
  const s5 = assessCourseSpanCoverage(shells)
  assert.equal(s5.sufficient, false, s5.reason)
  assert.match(s5.reason, /saved only as short lecture pages \(#1, #2, #4, #5, #6\)/)
  assert.deepEqual(s5.thinUnits, [1, 2, 4, 5, 6])
  // Live run 11: nine ~650-char lecture pages (+1 long one) counted as nine covered weeks, so the
  // decks they link were never read. Thin pages don't cover their week.
  const nineShells = [
    ...[1, 2, 3, 4, 5, 6, 7, 8].map((w) => snip(`Week ${w}: Lecture Video and Slides`, 'slides', 'y'.repeat(650))),
    snip('Week 12: Lecture Video and Slides', 'slides', 'z'.repeat(2400))
  ]
  const r11 = assessCourseSpanCoverage(nineShells)
  assert.equal(r11.sufficient, false, r11.reason)
  assert.deepEqual(r11.units, [12])
  assert.deepEqual(r11.thinUnits, [1, 2, 3, 4, 5, 6, 7, 8])
  assert.equal(isThinLectureShell({ title: 'Week 3: Lecture Video and Slides', sourceKind: 'slides', excerpt: 'y'.repeat(650) }), true)
  assert.equal(isThinLectureShell({ title: 'Week 3 transcript', sourceKind: 'transcript', excerpt: 'y'.repeat(650) }), false)
  assert.equal(isThinLectureShell({ title: 'Week 3 To-Do List', sourceKind: 'page', excerpt: 'short' }), false, 'admin pages are not lecture shells')
  // Once the decks are read (titled by week), the same weeks count
  const withDecks = [
    ...nineShells,
    snip('Week 3 – Supply and Demand slides', 'slides', 'd'.repeat(2600)),
    snip('Week 7 – Market Structures slides', 'slides', 'd'.repeat(2600))
  ]
  const r12 = assessCourseSpanCoverage(withDecks)
  assert.equal(r12.sufficient, true, r12.reason)
  assert.deepEqual(r12.units, [3, 7, 12])
  const rich = [
    ...thin,
    snip('Week 4 Reading: Kelp Forests', 'reading', 'x'.repeat(2000)),
    snip('Week 7 Lecture: Coral Bleaching', 'slides', 'x'.repeat(3500)),
    snip('Week 12 Reading: Fisheries Collapse', 'reading', 'x'.repeat(3000))
  ]
  const b = assessCourseSpanCoverage(rich)
  assert.equal(b.sufficient, true, b.reason)
  assert.deepEqual(b.units, [4, 7, 12])
  assert.deepEqual(b.thinUnits, [1, 2])

  const spread = pickSpreadUnits(Array.from({ length: 16 }, (_, i) => i + 1), [1, 2], 4)
  assert.equal(spread.length, 4)
  assert.ok(spread.every((u) => u > 2), 'skips covered units')
  assert.ok(spread[0] <= 6 && spread[spread.length - 1] >= 13, `spread over the term: ${spread.join(',')}`)
  assert.deepEqual(pickSpreadUnits([3, 4], [], 4), [3, 4])
}

/** A deck linked from a week's lecture page is saved under that week. */
function linkedDocTitleCase(): void {
  assert.equal(linkedDocTitle('Lecture Slides', 'Week 5: Lecture Video and Slides'), 'Week 5 – Lecture Slides')
  assert.equal(linkedDocTitle('Module 3 Reading', 'Week 5: Lecture Video and Slides'), 'Module 3 Reading', 'own unit wins')
  assert.equal(linkedDocTitle('Project Rubric', 'Final Project'), 'Project Rubric')
  assert.equal(linkedDocTitle('  Slides  ', undefined), 'Slides')
  assert.equal(unitNumberOf(linkedDocTitle('Slides (Google)', 'Unit 11 - Policy')), 11)
}

/** Canvas/Moodle style: every unit's items are real links on one modules page. */
function moduleLinksCase(): void {
  const links = [
    { text: 'Home', href: `${ORIGIN}/courses/9/home` },
    { text: 'Syllabus', href: `${ORIGIN}/courses/9/syllabus` },
    { text: 'Other school', href: 'https://elsewhere.example.org/week-5-lecture-slides.pdf' }
  ]
  for (let w = 1; w <= 12; w++) {
    links.push(
      { text: `Week ${w} Lecture Slides`, href: `${ORIGIN}/courses/9/files/${100 + w}/download` },
      { text: `Week ${w} Lecture Video`, href: `${ORIGIN}/courses/9/pages/week-${w}-video` },
      { text: `Week ${w} Quiz`, href: `${ORIGIN}/courses/9/quizzes/${200 + w}` },
      { text: `Week ${w} Discussion`, href: `${ORIGIN}/courses/9/discussion_topics/${300 + w}` },
      { text: `Week ${w} To-Do List`, href: `${ORIGIN}/courses/9/pages/week-${w}-todo` }
    )
  }
  const cached = new Set([`${ORIGIN}/courses/9/files/103/download`])
  const picks = selectCourseSpanLinks({
    links,
    pageUrl: `${ORIGIN}/courses/9/modules`,
    coveredUnits: [1, 2],
    isCached: (h) => cached.has(h),
    limit: 4
  })
  assert.equal(picks.length, 4)
  const units = picks.map((p) => p.unit)
  assert.equal(new Set(units).size, 4, 'one pick per unit')
  assert.ok(units.every((u) => u !== null && u > 2 && u !== 3), `uncovered, uncached units: ${units.join(',')}`)
  assert.ok(Math.max(...(units as number[])) - Math.min(...(units as number[])) >= 6, 'spread across the term')
  for (const p of picks) {
    assert.match(p.link.text, /Lecture Slides/, `prefers the slide file over the video page: ${p.link.text}`)
    assert.ok(p.link.href.startsWith(ORIGIN), 'same origin only')
    assert.equal(p.kind, 'slides')
  }
}

/** D2L style: a script-driven table of contents whose unit folders have no hrefs. */
function tocCase(): void {
  const entries = [
    { text: 'Start Here', selected: false },
    { text: 'Course Syllabus', selected: false },
    ...Array.from({ length: 16 }, (_, i) => ({ text: `Week ${i + 1}: Topic ${String.fromCharCode(65 + i)}`, selected: false })),
    { text: 'Week 16 To-Do List', selected: false },
    { text: 'Bookmarks', selected: false }
  ]
  const ranked = rankCourseSpanNavEntries(entries, [1, 2], new Set(), 4)
  assert.equal(ranked.length, 4)
  const units = ranked.map((e) => unitNumberOf(e.text) as number)
  assert.ok(units.every((u) => u > 2), 'skips covered weeks')
  assert.ok(ranked.every((e) => !/to-do|syllabus|start here/i.test(e.text)), 'never expands admin entries')
  assert.ok(units[0] <= 6 && units[units.length - 1] >= 13, `spread: ${units.join(',')}`)
  // Already-clicked entries are skipped on the next round
  const next = rankCourseSpanNavEntries(entries, [1, 2], new Set([ranked[0].text.toLowerCase()]), 4)
  assert.ok(!next.some((e) => e.text === ranked[0].text))
}

/**
 * Live 2026-12-10: re-ranking after every click walked the term week by week (4, 5, 6, 7). The
 * planner fixes the spread from the first listing; a planned week without a lecture is replaced by
 * a fresh spread pick, never by its neighbour by default.
 */
function plannerCase(): void {
  const entries = Array.from({ length: 16 }, (_, i) => ({ text: `Week ${i + 1}: Topic ${String.fromCharCode(65 + i)}` }))
  const rank = createCourseSpanNavPlanner<{ text: string }>([1, 2], 4)
  const clicked = new Set<string>()
  const order: number[] = []
  for (let i = 0; i < 4; i++) {
    const pick = rank(entries, clicked)[0]
    clicked.add(pick.text.toLowerCase())
    order.push(unitNumberOf(pick.text) as number)
  }
  assert.equal(new Set(order).size, 4)
  const sorted = [...order].sort((a, b) => a - b)
  assert.ok(sorted[1] - sorted[0] >= 2 && sorted[2] - sorted[1] >= 2, `planned spread, not consecutive weeks: ${order.join(',')}`)
  assert.ok(sorted[3] >= 13, `reaches late term: ${order.join(',')}`)
  // Plan exhausted (e.g. a planned week had no lecture) → still a new, uncovered, unclicked week
  const extra = rank(entries, clicked)[0]
  const u = unitNumberOf(extra.text) as number
  assert.ok(u > 2 && !order.includes(u), `fallback pick is new: ${u}`)
}

/** Graded activities and external-tool launches are not lecture material (live: "Video Assignment" via LTI). */
function activityExclusionCase(): void {
  const picks = selectCourseSpanLinks({
    links: [
      { text: 'Video Assignment', href: `${ORIGIN}/d2l/ext/rp/9/lti/framedlaunch/abc` },
      { text: 'Week 7 Homework Assignment', href: `${ORIGIN}/d2l/le/content/9/viewContent/77/View` },
      { text: 'Publisher Readings', href: `${ORIGIN}/d2l/le/9/lti/launch/xyz` },
      { text: 'Week 7: Lecture Video and Slides', href: `${ORIGIN}/d2l/le/content/9/viewContent/70/View` }
    ],
    pageUrl: `${ORIGIN}/d2l/le/content/9/Home`,
    coveredUnits: [],
    isCached: () => false
  })
  assert.deepEqual(picks.map((p) => p.link.text), ['Week 7: Lecture Video and Slides'])
}

function existingSubjectCase(): void {
  assert.equal(
    existingSubjectFrom([
      { kind: 'text', label: 'Search Topic', value: 'tourism' },
      { kind: 'select', label: 'Sort by', value: 'Most Recent Activity' },
      { kind: 'text', label: 'Subject', value: 'My Biggest Takeaway' }
    ]),
    'My Biggest Takeaway'
  )
  assert.equal(existingSubjectFrom([{ kind: 'text', label: 'Page Number', value: '1' }]), '')
  assert.equal(existingSubjectFrom(undefined), '')
}

function orderingCase(): void {
  const snippets = [
    snip('Week 16 To-Do List', 'reading'),
    snip('BIOL 210 Syllabus', 'syllabus'),
    snip('Week 12 Reading: Fisheries Collapse', 'reading'),
    snip('Final Project Instructions', 'reading'),
    snip('Week 1 Lecture: Introduction', 'slides'),
    snip('Week 7 Lecture: Coral Bleaching', 'slides'),
    snip('Guest Talk: Kelp Forest Restoration', 'transcript')
  ]
  const ordered = orderCourseSpanSnippets(snippets, 6).map((s) => s.title)
  assert.deepEqual(ordered, [
    'Week 1 Lecture: Introduction',
    'Week 7 Lecture: Coral Bleaching',
    'Week 12 Reading: Fisheries Collapse',
    'Guest Talk: Kelp Forest Restoration',
    'BIOL 210 Syllabus'
  ])
}

function cueCase(): void {
  const page = [
    'Subscribe to this thread',
    'Week 16: What Was Your Biggest Takeaway? (Discussion Post)',
    'Answer the question of the week: What was your biggest takeaway from this course?',
    'To create a discussion post, simply click "Start New Thread." Make up a title for your post. When you are done, click "update".',
    'Late policy applies.'
  ].join('\n')
  const need = assessAssignmentContextNeed({
    title: 'Week 16: What Was Your Biggest Takeaway? (Discussion Post)',
    itemType: 'discussion',
    pageText: page,
    pageUrl: `${ORIGIN}/d2l/le/1/discussions/topics/5/View`
  })
  for (const junk of ['Start New Thread', 'update', 'Subscribe to this thread']) {
    assert.ok(!need.cues.some((c) => c.toLowerCase() === junk.toLowerCase()), `UI cue dropped: ${junk} (got ${need.cues.join(' | ')})`)
  }
}

const TASK = detectOpenWritingTask({ title: 'Week 16: What Was Your Biggest Takeaway? (Discussion Post)' })

function src(title: string, sourceKind: string, text: string): GroundedSourceText {
  return { title, sourceKind, text }
}

function writingCases(): void {
  const lectures = [
    src('Week 3 Lecture: Coral Bleaching', 'slides', 'Bleaching happens when water stays 1.5 degrees above the summer maximum. The Great Barrier Reef lost half its coral.'),
    src('Week 9 Reading: Fisheries Collapse', 'reading', 'The Grand Banks cod fishery collapsed in 1992 after decades of overfishing.')
  ]
  const admin = [src('BIOL 210 Syllabus', 'syllabus', 'Grading: participation 20%. Schedule: Week 3 coral reefs.'), src('Week 16 To-Do List', 'reading', 'Read chapter 16. 0 of 4 items complete')]
  const plan: WritingPlan = {
    prompt: 'What was your biggest takeaway from this course?',
    spec: null,
    requirements: [],
    studentSteps: [],
    length: writingLengthTarget(TASK, []),
    sources: [...admin, ...lectures],
    courseWide: true
  }
  const block = buildWritingRequirementsContext(plan, TASK)
  assert.match(block, /whole course: draw on 2–3 different weeks/)
  assert.match(block, /Week 3 Lecture: Coral Bleaching/)
  assert.ok(!/"BIOL 210 Syllabus"|"Week 16 To-Do List"/.test(block), 'admin pages are not offered as citations')

  const adminOnly = buildWritingRequirementsContext({ ...plan, sources: admin, courseWide: false }, TASK)
  assert.match(adminOnly, /Only course administration pages were found/)

  // Naming the syllabus is not specificity; naming a lecture's concrete detail is
  const vague = checkWritingSpecificity({ text: 'As the BIOL 210 Syllabus says, this class taught me a lot.', sources: admin, promptText: plan.prompt })
  assert.equal(vague.measurable, false)
  assert.match(vague.reason, /only course admin pages/)
  const mixedVague = checkWritingSpecificity({ text: 'The BIOL 210 Syllabus and the Week 16 To-Do List show how much we covered.', sources: [...admin, ...lectures], promptText: plan.prompt })
  assert.equal(mixedVague.specific, false, mixedVague.reason)
  const specific = checkWritingSpecificity({
    text: 'The Week 3 lecture on coral bleaching stuck with me: the Great Barrier Reef lost half its coral.',
    sources: [...admin, ...lectures],
    promptText: plan.prompt
  })
  assert.equal(specific.specific, true, specific.reason)
  // Live run 12: one source named by week AND title must not hide the other weeks the post cites
  const decks = [
    src('Week 1: Introduction', 'slides', 'Economic and social impacts of tourism.'),
    src('Week 7: Market intervention', 'slides', 'Free markets, efficiency and government intervention.'),
    src('Week 13: Environmental Impacts', 'slides', 'Open-access resources and waste disposal capacity.')
  ]
  const three = checkWritingSpecificity({
    text: 'It started with Week 1: Introduction and its focus on impacts. Later in Week 13: Environmental Impacts we looked at open-access resources, and the Week 7: Market intervention lecture showed why free markets fall short.',
    sources: decks,
    promptText: plan.prompt
  })
  assert.equal(three.specific, true, three.reason)
  assert.equal((three.reason.match(/Week 1: Introduction/g) || []).length, 1, three.reason)
  assert.match(three.reason, /Week 7: Market intervention/)
  assert.match(three.reason, /Week 13: Environmental Impacts/)
}

export const suite: TestSuite = {
  name: 'course-span grounding (whole-course prompts)',
  run: async () => {
    scopeCases()
    adminCases()
    coverageCases()
    linkedDocTitleCase()
    moduleLinksCase()
    tocCase()
    plannerCase()
    activityExclusionCase()
    existingSubjectCase()
    orderingCase()
    cueCase()
    writingCases()
    console.log('  ✓ course-span: scope detection, admin vs content, spread picks (links/TOC/folders), context order, UI cues, writing steer + specificity, stable plan, no LTI/assignments, kept subject')
  }
}
