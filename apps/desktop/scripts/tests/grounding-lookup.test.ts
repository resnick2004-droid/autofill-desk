/**
 * When grounding must open the course to read more (benchmark W2, 2026-12-10).
 *
 * A Week 6 discussion was grounded in the syllabus, a Week 2 to-do list and Week 1: the rule
 * "numbered material the assignment names must be looked up" applied to deliverables only, and the
 * saved Week 6 page was a thin shell (title + a link to its slides) that counted as "Week 6 covered"
 * yet was never re-read. Synthetic data, no network.
 */
import assert from 'node:assert/strict'
import type { CourseContextSnippet, CourseContextStore } from '../../electron/services/autofill/portal/course/course-context-store'
import {
  assessAssignmentContextNeed,
  coveringTitles,
  isDocumentLink,
  isSameItemTitle,
  isStylizedCasePhrase,
  isUiChromePhrase,
  needsCourseLookup,
  selectCueMatchingLinks,
  uncoveredNumberedCues
} from '../../electron/services/autofill/portal/fallback/reactive-grounding'
import { isThinLectureShell } from '../../electron/services/autofill/portal/course/course-span'
import type { TestSuite } from './suites'

const snippet = (title: string, chars: number, url: string): CourseContextSnippet =>
  ({
    id: `s_${title}`,
    courseKey: 'bio 210',
    courseName: 'BIO 210',
    title,
    sourceKind: 'slides',
    sourceUrl: url,
    excerpt: 'x'.repeat(chars),
    keywords: [],
    fetchedAt: 1
  }) as unknown as CourseContextSnippet

export const suite: TestSuite = {
  name: 'Grounding lookup (named units are read, even for discussions; thin shells re-opened)',
  run: async () => {
    const base = { hasCourseUrl: true, courseSpanShort: false, hasCues: true, isDeliverable: false, savedChars: 5000, savedSources: 3, fetchedCount: 0, missingReferenced: 0 }
    assert.equal(needsCourseLookup(base), false, 'a discussion with plenty saved and nothing named missing: no lookup')
    assert.equal(needsCourseLookup({ ...base, missingReferenced: 1 }), true, 'W2: the named week is missing → look it up, discussion or not')
    assert.equal(needsCourseLookup({ ...base, isDeliverable: true, missingReferenced: 1 }), true)
    assert.equal(needsCourseLookup({ ...base, hasCourseUrl: false, missingReferenced: 1 }), false, 'no course link: nothing to open')
    assert.equal(needsCourseLookup({ ...base, savedChars: 400 }), true, 'too little saved')
    assert.equal(needsCourseLookup({ ...base, hasCues: false }), false)
    assert.equal(needsCourseLookup({ ...base, isDeliverable: true, savedSources: 1 }), true)
    assert.equal(needsCourseLookup({ ...base, courseSpanShort: true, hasCues: false }), true)

    // A thin shell must not count as covering its unit
    const shell = snippet('Unit 6: Lecture Video and Slides', 563, 'https://lms.example.edu/content/unit6')
    const rich = snippet('Unit 7: Predator-prey dynamics', 9000, 'https://lms.example.edu/content/unit7')
    assert.ok(isThinLectureShell(shell))
    const covering = [shell, rich].filter((s) => !isThinLectureShell(s)).map((s) => s.title)
    assert.deepEqual(uncoveredNumberedCues(['Unit 6', 'Unit 7'], covering), ['Unit 6'])

    // The saved shell is re-opened for the missing unit; other saved pages are still skipped
    const saved = new Map([shell, rich].map((s) => [s.sourceUrl, s]))
    const store = { findBySourceUrl: (_c: string, url: string) => saved.get(url) ?? null } as unknown as CourseContextStore
    const links = [
      { text: 'Unit 6: Lecture Video and Slides', href: 'https://lms.example.edu/content/unit6', context: '' },
      { text: 'Unit 7: Predator-prey dynamics', href: 'https://lms.example.edu/content/unit7', context: '' }
    ]
    const missing = ['Unit 6']
    const reopen = (s: CourseContextSnippet) => isThinLectureShell(s) && uncoveredNumberedCues(missing, [s.title]).length < missing.length
    const withReopen = selectCueMatchingLinks(links as never, ['Unit 6'], 'Unit 6 discussion', 'https://lms.example.edu/disc/1', 'BIO 210', store, 2, [], reopen)
    assert.deepEqual(withReopen.map((t) => t.link.text), ['Unit 6: Lecture Video and Slides'])
    const without = selectCueMatchingLinks(links as never, ['Unit 6'], 'Unit 6 discussion', 'https://lms.example.edu/disc/1', 'BIO 210', store, 2)
    assert.deepEqual(without, [], 'old behaviour: every saved page skipped')

    // W2 rerun: the lookup read only the Unit 6 overview (663 chars) and its to-do list, and the
    // "still missing?" check counted that overview as Unit 6 covered — so the AI navigator never
    // went inside for the lecture. Both checks now share one rule.
    const overview = snippet('Unit 6: Market Structure and Pricing', 663, 'https://lms.example.edu/content/home')
    assert.deepEqual(coveringTitles([overview, rich]), ['Unit 7: Predator-prey dynamics'])
    assert.deepEqual(uncoveredNumberedCues(['Unit 6'], coveringTitles([overview, rich])), ['Unit 6'], 'overview read → Unit 6 still missing')
    const lecture = snippet('Unit 6 Lecture: Monopolistic Competition', 6000, 'https://lms.example.edu/content/unit6/lecture')
    assert.deepEqual(uncoveredNumberedCues(['Unit 6'], coveringTitles([overview, lecture])), [], 'lecture read → covered')
    // W2 rerun 2: the saved "Week 6 To-Do List" (an admin page, so never a "thin shell") then counted
    // as Week 6 covered and the lookup was skipped. Admin pages named after a unit don't cover it.
    const todo = snippet('Next Topic: Unit 6 To-Do List', 416, 'https://lms.example.edu/content/todo6')
    const announce = snippet('Unit 6 Announcements', 2400, 'https://lms.example.edu/news/6')
    assert.deepEqual(uncoveredNumberedCues(['Unit 6'], coveringTitles([overview, todo, announce, rich])), ['Unit 6'])
    const syllabus = { ...snippet('Unit 6 Syllabus excerpt', 9000, 'https://lms.example.edu/syllabus'), sourceKind: 'syllabus' } as CourseContextSnippet
    assert.deepEqual(coveringTitles([syllabus]), [], 'the syllabus frames the course but is not Unit 6 material')
    // A topic lecture whose title merely contains an admin word still covers its unit
    const grading = snippet('Unit 6 Lecture: Grading Systems in Tourism', 7000, 'https://lms.example.edu/content/unit6/l')
    assert.deepEqual(uncoveredNumberedCues(['Unit 6'], coveringTitles([grading])), [])
    // ECON 320 capture: the final project's Week 16 instructions doc IS the Week 16 material it names
    const spec = snippet('Week 16 – Final Project Instructions Google Doc', 10413, 'https://docs.example.com/d/1')
    assert.deepEqual(uncoveredNumberedCues(['Week 16'], coveringTitles([spec])), [])
    const guidelinesShell = snippet('Week 16: Lecture Video and Project Guidelines', 681, 'https://lms.example.edu/content/w16')
    assert.deepEqual(uncoveredNumberedCues(['Week 16'], coveringTitles([guidelinesShell])), ['Week 16'], 'a 681-char page is still a shell')

    // Cloud documents and files are read as documents, never browsed as "unit folders"
    assert.ok(isDocumentLink('https://docs.google.com/presentation/d/1AbCdEfGhIjKlMn/edit'))
    assert.ok(isDocumentLink('https://lms.example.edu/files/week6.pdf'))
    assert.ok(!isDocumentLink('https://lms.example.edu/content/week6'))

    // Discussion-page noise must not take search-cue slots
    assert.ok(isUiChromePhrase('Most Recent Activity'), 'thread-list sort label')
    assert.ok(isUiChromePhrase('Oldest First'))
    assert.ok(!isUiChromePhrase('Most Favored Nation'), 'real subject matter survives')
    assert.ok(isStylizedCasePhrase('AiRLiNE SeAt PriCiNG'), "a classmate's stylized thread title")
    for (const name of ['iPhone Pricing', "McDonald's Franchise Model", 'PowerPoint Slides', 'LaTeX Template', 'YouTube McKinsey Report', 'Product Differentiation'])
      assert.ok(!isStylizedCasePhrase(name), `${name} is an ordinary name`)
    assert.ok(isUiChromePhrase('Attendance More Side'), 'nav widget label')

    // W2 rerun 3: the assignment's own content-tree entry was saved as course material
    assert.ok(isSameItemTitle('Week 6: What is an Example of Product Differentiation?', 'Week 6: What is an Example of Product Differentiation? (Discussion)'))
    assert.ok(isSameItemTitle('Lab 3 Report - Assignment', 'Lab 3 Report'))
    assert.ok(!isSameItemTitle('Week 6: Lecture Video and Slides', 'Week 6: What is an Example of Product Differentiation? (Discussion)'))
    assert.ok(!isSameItemTitle('Quiz', 'Quiz (Discussion)'), 'too short to judge')
    const tree = [
      { text: 'Week 6: What is an Example of Product Differentiation?', href: 'https://lms.example.edu/content/view/335', context: '' },
      { text: 'Week 6: Lecture Video and Slides', href: 'https://lms.example.edu/content/view/337', context: '' }
    ]
    const emptyStore = { findBySourceUrl: () => null } as unknown as CourseContextStore
    const picked = selectCueMatchingLinks(tree as never, ['Week 6', 'Product Differentiation'], 'Week 6: What is an Example of Product Differentiation? (Discussion)', 'https://lms.example.edu/disc/topic/6', 'ECON 320', emptyStore, 2)
    assert.deepEqual(picked.map((t) => t.link.text), ['Week 6: Lecture Video and Slides'], 'own entry skipped')

    const need = assessAssignmentContextNeed({
      title: 'Week 6: What is an Example of Product Differentiation? (Discussion)',
      itemType: 'discussion',
      pageText:
        'Week 6: What is an Example of Product Differentiation?\nDescribe an example from the Week 6 lecture.\nMost Recent Activity\nAiRLiNE SeAt PriCiNG\nStart a New Thread',
      pageUrl: 'https://lms.example.edu/disc/topic/6'
    })
    assert.ok(need.cues.includes('Week 6'), `cues: ${need.cues.join(' | ')}`)
    assert.ok(!need.cues.some((c) => /most recent|airline/i.test(c)), `no thread-list noise in cues: ${need.cues.join(' | ')}`)
  }
}
