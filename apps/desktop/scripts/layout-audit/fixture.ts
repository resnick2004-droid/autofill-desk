/**
 * A made-up student for the Study layout audit: an in-memory stand-in for the Study bridge with
 * long names, a long formula and every kind of card, so each screen is drawn at its fullest.
 * Nothing here is real coursework.
 */
import { DEFAULT_KEYBINDS } from '@copilot/shared'
import { unavailablePage, unavailablePageNote } from '../../electron/services/autofill/portal/mission/page-unavailable'
import type { AutoFillActionLogEntry, AutoFillState, CoursePageView, PortalMissionItem, PortalMissionPlan, StudyAnswerResult, StudyBlockView, StudyBridgeApi, StudyCardView, StudyCourseView, StudyExamView, StudyGuideView, StudyNoteView, StudyOverview, StudyPracticeCourseView, StudyQuestionView } from '@copilot/shared'

/** full: every list at its fullest · empty: nothing due · unread: a course the app has not read ·
 * signed-out: AutoFill Desk's own browser, signed out of the school · first-run: a new install · first-run-ai: a new install at the connect-the-AI step (school set, own browser, no key) */
export type AuditVariant = 'full' | 'empty' | 'unread' | 'signed-out' | 'first-run' | 'first-run-ai' | 'running'

// Days count from the real today: Home and Calendar place work against the computer's clock
const NOW = new Date()
const day = (n: number): string => {
  const d = new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate() + n)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
const TODAY = day(0)
const COURSE = 'ECON 210 — Principles of Microeconomics (Section 351, Spring)'
const UNITS = ['Unit 1: Supply and Demand', 'Unit 2: Elasticity and Its Applications to Tax Incidence', 'Unit 3: Costs of Production', 'Unit 4: Perfect Competition', 'Unit 5: Monopoly and Antitrust Policy', 'Unit 6: Externalities']

function blocks(): StudyBlockView[] {
  const out: StudyBlockView[] = [{ id: 'b0', day: day(0), kind: 'learn', minutes: 45, topicIds: ['m1'], topics: [UNITS[0]], done: true, movedFrom: day(-1) }]
  UNITS.slice(1).forEach((u, i) => {
    out.push({ id: `b${i + 1}`, day: day(i), kind: 'learn', minutes: 40, topicIds: [`m${i + 2}`], topics: [u], done: false })
    if (i > 1) out.push({ id: `r${i + 1}`, day: day(i), kind: 'review', minutes: 15, topicIds: [`m${i}`], topics: [UNITS[i - 1]], done: false })
  })
  out.push({ id: 'final', day: day(6), kind: 'final-review', minutes: 60, topicIds: UNITS.map((_, i) => `m${i + 1}`), topics: UNITS, done: false })
  return out
}

function exams(): StudyExamView[] {
  const plan = { short: true, doneMinutes: 45, totalMinutes: 365, blocks: blocks() }
  return [
    { id: 'e1', course: COURSE, title: 'Midterm exam 2 (Units 1–6, in person, bring a calculator)', at: `${day(7)}T10:00`, kind: 'exam', source: 'checklist', itemId: 'mid', weight: 0.25, weightFrom: 'Midterm exams', daysLeft: 2, plan },
    // Two quizzes the course closes together are one sitting, found in the course's own data
    { id: 'e2', course: 'HIST 152', title: 'Week 13: Quiz + Week 15: Quiz', at: `${day(9)}T23:59`, kind: 'quiz', source: 'course', weight: 0.018, weightFrom: 'Weekly quizzes', daysLeft: 9, plan: { short: false, doneMinutes: 0, totalMinutes: 60, blocks: [{ id: 'q1', day: day(8), kind: 'final-review', minutes: 60, topicIds: ['*'], topics: ['Week 13: Quiz + Week 15: Quiz'], done: false }] } },
    { id: 'e3', course: 'BIO 110', title: 'Final exam', at: `${day(40)}T08:30`, kind: 'exam', source: 'manual', weight: 0.4, daysLeft: 40, plan: null }
  ]
}

function overview(variant: AuditVariant): StudyOverview {
  if (variant === 'empty') return { today: TODAY, habit: { streakDays: 0, practicedToday: false, paused: true, minutesToday: 0, goalMinutes: 60 }, dailyMinutes: 60, exams: [], agenda: [], courses: [] }
  const all = exams()
  const agenda = all[0].plan!.blocks.filter((b) => b.day === TODAY).map((block) => ({ examId: 'e1', examTitle: all[0].title, course: COURSE, block }))
  return { today: TODAY, habit: { streakDays: 12, practicedToday: true, paused: false, minutesToday: 35, goalMinutes: 60 }, dailyMinutes: 60, exams: all, agenda, courses: [COURSE, 'HIST 152', 'BIO 110', 'PHIL 230 — Social and Political Philosophy'] }
}

const NOTES: StudyNoteView[] = [
  { id: 'n1', title: 'From office hours', body: 'Always state the sign of the elasticity and say what it means in words.\nShow the midpoint formula once, then only the numbers.', topicId: 'm2', topicTitle: UNITS[1], useInAssignments: true },
  { id: 'n2', title: 'Graphs', body: 'Label both axes and every curve.', topicId: '*', topicTitle: '', useInAssignments: false }
]

function course(variant: AuditVariant): StudyCourseView {
  if (variant === 'unread') return { course: COURSE, courseType: 'mixed', ready: false, sourcesRead: 0, topics: [], summary: { unseen: 0, shaky: 0, solid: 0 }, notes: [], sessionMinutes: 25, simpler: false }
  const levels = ['shaky', 'unseen', 'unseen', 'shaky', 'solid', 'solid'] as const
  const whys = ['forgetting', 'new', 'new', 'due', 'keep-fresh', 'keep-fresh'] as const
  return {
    course: COURSE,
    courseType: 'quant',
    ready: true,
    sourcesRead: 14,
    topics: UNITS.map((title, i) => ({ id: `m${i + 1}`, title, level: levels[i], why: whys[i], entries: 7 })),
    summary: { unseen: 2, shaky: 2, solid: 2 },
    notes: NOTES,
    sessionMinutes: 25,
    simpler: true
  }
}

const LONG = 'The percentage change in quantity demanded divided by the percentage change in price, measured along the demand curve between two points with the midpoint method so the answer is the same in both directions.'

function cards(): StudyCardView[] {
  const base = { topicId: 'm2', topicTitle: UNITS[1], sources: ['Unit 2 slides — Elasticity and Its Applications (Week 5 lecture deck), p. 4', 'Mankiw, Principles of Economics, Chapter 5, p. 91'], minutes: 3, starred: false }
  return [
    { ...base, id: 'c1', entryId: 'x1', format: 'explain', front: 'Price elasticity of demand', body: LONG },
    { ...base, id: 'c2', entryId: 'x2', format: 'worked-example', front: 'A 10 percent price rise cuts quantity by 5 percent', body: 'Elasticity = -5% / 10% = -0.5, so demand is inelastic and total revenue rises.\nPED = ((Q2 − Q1) / ((Q2 + Q1) / 2)) / ((P2 − P1) / ((P2 + P1) / 2))', starred: true },
    { ...base, id: 'c3', entryId: 'x3', format: 'practice-problem', front: 'Price rises from 10 to 12 and quantity falls from 100 to 80. What is the elasticity with the midpoint method, and is demand elastic?', back: '(−20 / 90) / (2 / 11) = −1.22: elastic.' },
    { ...base, id: 'c4', entryId: 'x4', format: 'flashcard', front: 'Inelastic demand', back: 'Quantity changes by a smaller percentage than price does.' },
    { ...base, id: 'c5', entryId: 'x5', format: 'compare-arguments', front: 'Who bears a tax on sellers?', sides: [{ title: 'Statutory view', text: 'The side that hands the money to the government bears it.' }, { title: 'Economic view', text: `The less elastic side bears more of it, whoever pays. ${LONG}` }] },
    { ...base, id: 'c6', entryId: 'x6', format: 'quiz', front: 'A good with many close substitutes tends to have more _____ demand.', back: 'elastic' }
  ]
}

function guide(): StudyGuideView {
  return {
    course: COURSE,
    title: `${COURSE} — Midterm exam 2: cheat sheet`,
    sections: UNITS.slice(0, 4).map((heading, i) => ({
      topicId: `m${i + 1}`,
      heading,
      level: (['shaky', 'unseen', 'unseen', 'solid'] as const)[i],
      lines: [
        ...(i === 1 ? [{ label: 'From office hours', text: NOTES[0].body, note: true, tag: '[my note]' }] : []),
        { label: 'Price elasticity of demand', text: LONG, note: false, tag: `[${i + 1}, p. 4]` },
        { label: 'PED', text: '((Q2 − Q1) / ((Q2 + Q1) / 2)) / ((P2 − P1) / ((P2 + P1) / 2))', note: false, tag: `[${i + 1}, p. 5]` },
        { label: 'Total revenue test', text: '', note: false, tag: `[${i + 1}]` }
      ]
    })),
    sources: ['Unit 1 slides', 'Unit 2 slides — Elasticity and Its Applications (Week 5 lecture deck)', 'Unit 3 slides', 'Mankiw, Principles of Economics, Chapter 5'],
    leftOut: 7
  }
}

const COMMENT =
  'Your graph labels are clear and the midpoint method is right. Next time state what an elasticity of -1.22 means for the seller’s revenue in one sentence, and say which side of the tax bears more of it and why.'
const AI_RULE = 'Generative AI tools may be used to brainstorm and to check your grammar, but every answer you hand in must be your own work and you must name any tool you used in a note at the end of the file. Using a tool to write or solve a graded item is not allowed.'

/** A course with long names, every unit filled, a test, a rule and grades with and without a comment. */
function coursePage(variant: AuditVariant, name: string): CoursePageView {
  if (variant === 'unread' || name !== COURSE) {
    return { course: name, code: name.split(/\s/)[0], name, portal: 'learn.example.edu', filesRead: 0, ready: false, units: [], nextTest: null, rule: null, grades: [] }
  }
  const levels = [1, 0.5, 0, 0.25, 0.9, 0] as const
  return {
    course: COURSE,
    code: 'ECON 210',
    name: 'Principles of Microeconomics (Section 351, Spring)',
    portal: 'learn.example.edu',
    filesRead: 14,
    ready: true,
    units: UNITS.map((title, i) => ({
      id: `m${i + 1}`,
      title,
      files: [
        { id: `f${i}a`, title: `Week ${i + 1} lecture slides — ${title.split(':')[1]?.trim() ?? title}.pptx`, read: i < 4 },
        { id: `f${i}b`, title: `Reading ${i + 1}: Mankiw, Principles of Economics, Chapter ${i + 4}.pdf`, read: i < 3 }
      ],
      work: [
        { key: `node:a${i}`, title: `Problem Set ${i + 1}: ${title.split(':')[1]?.trim() ?? title} (Cengage MindTap, 24 questions)`, kind: 'assignment' as const, dueAt: `${day(i * 7 - 5)}T23:59`, ...(i < 2 ? { score: { earned: 18 - i, possible: 20 } } : {}) },
        ...(i % 2 === 0 ? [{ key: `node:q${i}`, title: `Week ${i + 1} quiz`, kind: 'quiz' as const, dueAt: `${day(i * 7 - 3)}T23:59` }] : [])
      ],
      concepts: 7,
      mastery: { solid: Math.round(levels[i] * 7), shaky: 0, unseen: 7 - Math.round(levels[i] * 7) },
      progress: levels[i]
    })),
    nextTest: { examId: 'e1', title: 'Midterm exam 2 (Units 1–6, in person, bring a calculator)', at: `${day(7)}T10:00`, daysLeft: 7, readiness: 0.41, units: UNITS.slice(0, 3) },
    rule: { text: AI_RULE, foundIn: 'ECON 210 Syllabus Spring (final).pdf', page: 4 },
    grades: [
      { key: 'node:a0', title: 'Problem Set 1: Supply and Demand (Cengage MindTap, 24 questions)', earned: 18, possible: 20, gradedAt: `${day(-12)}T09:00:00.000Z`, feedback: COMMENT, fedPractice: true },
      { key: 'node:a1', title: 'Problem Set 2: Elasticity and Its Applications to Tax Incidence', earned: 17, possible: 20, gradedAt: `${day(-5)}T09:00:00.000Z`, fedPractice: true },
      { key: 'node:q0', title: 'Week 1 quiz', earned: 7.5, possible: 10, gradedAt: `${day(-3)}T09:00:00.000Z`, feedback: 'Review the difference between a movement along the curve and a shift of it.', fedPractice: false }
    ]
  }
}

// ---------------------------------------------------------------- practice

const IDEAS = ['Price elasticity of demand and its midpoint formula', 'Elastic, inelastic and unit-elastic demand', 'Total revenue test', 'Cross-price and income elasticity', 'Who bears a tax: statutory and economic incidence']

function practiceView(variant: AuditVariant): StudyPracticeCourseView {
  if (variant === 'unread') return { course: COURSE, answered: 0, dueNow: 0, grades: [], outside: [], concepts: [], units: [] }
  const levels = ['shaky', 'unseen', 'solid', 'shaky', 'solid'] as const
  return {
    course: COURSE,
    answered: 31,
    dueNow: 0,
    nextReviewAt: new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate() + 1, 9).toISOString(),
    grades: [
      { title: 'Quiz 3: Elasticity (Cengage MindTap)', earned: 7, possible: 10, gradedAt: new Date(NOW.getTime() - 2 * 86_400_000).toISOString() },
      { title: 'Problem Set 4', earned: 18, possible: 20, gradedAt: new Date(NOW.getTime() - 6 * 86_400_000).toISOString() }
    ],
    outside: [
      { concept: 'Price elasticity of demand', from: 'OpenStax', title: 'Principles of Microeconomics 3e', url: 'https://openstax.org/details/books/principles-microeconomics-3e', about: 'Free open textbook for the wider subject, with its own index to search.' },
      { concept: 'Price elasticity of demand', from: 'Wikipedia', title: 'Price elasticity of demand', url: 'https://en.wikipedia.org/wiki/Price_elasticity_of_demand', about: 'Plain overview: Price elasticity of demand is a measure of how much the quantity demanded of a good responds to a change in its price.' },
      { concept: 'Price elasticity of demand', from: 'MIT OpenCourseWare', title: 'Economic Analysis for Business Decisions (a long course title that wraps across two lines)', url: 'https://ocw.mit.edu/courses/15-010-economic-analysis-for-business-decisions-fall-2004/', about: 'Free MIT course material that teaches price elasticity of demand.' },
      { concept: 'Who bears a tax: statutory and economic incidence', from: 'Wikipedia', title: 'Tax incidence', url: 'https://en.wikipedia.org/wiki/Tax_incidence', about: 'Plain overview: Tax incidence is the analysis of the effect of a particular tax on the distribution of economic welfare.' },
      { concept: 'Total revenue test', from: 'Open-access paper', title: 'A very long open-access paper title that goes on and on about revenue and elasticity', url: 'https://www.econstor.eu/bitstream/10419/220616/1/paper.pdf', about: 'Paper from 2012 on total revenue test, free to read in full.' },
      { concept: 'Cross-price elasticity', from: 'Wikipedia', title: 'Cross elasticity of demand', url: 'https://en.wikipedia.org/wiki/Cross_elasticity_of_demand', about: 'Plain overview of cross-price elasticity.' },
      { concept: 'Income elasticity', from: 'Wikipedia', title: 'Income elasticity of demand', url: 'https://en.wikipedia.org/wiki/Income_elasticity_of_demand', about: 'Plain overview of income elasticity.' }
    ],
    examUnits: { e1: ['m1', 'm2', 'm3', 'm4'] },
    concepts: UNITS.flatMap((unit, u) => IDEAS.slice(0, u === 1 ? 5 : 2).map((title, i) => ({ conceptId: `c${u}-${i}`, title, unitTitle: unit, level: levels[(u + i) % 5], retrievability: levels[(u + i) % 5] === 'solid' ? 0.92 : levels[(u + i) % 5] === 'shaky' ? 0.55 : 0 }))),
    units: UNITS.map((title, u) => ({ unitId: `m${u + 1}`, title, questions: 8, checked: 8, droppedNoAnchor: 0, droppedOther: 0 })),
    formats: []
  }
}

const q = (id: string, format: StudyQuestionView['format'], stem: string, choices?: string[]): StudyQuestionView => ({ id, unitTitle: UNITS[1], conceptTitle: IDEAS[0], format, stem, ...(choices ? { choices } : {}), madeBy: 'model', why: 'due' })
const QUESTIONS: StudyQuestionView[] = [
  q('q1', 'multiple-choice', 'A price rise from 10 to 12 cuts quantity from 100 to 80. With the midpoint method, is demand elastic, inelastic or unit elastic?', ['Inelastic, because quantity fell by less than half', 'Elastic, because the elasticity is about −1.22', 'Unit elastic, because price and quantity both moved by about 20 percent']),
  q('q2', 'numeric', 'What is the midpoint elasticity, to two decimal places, when price rises from 10 to 12 and quantity falls from 100 to 80?'),
  q('q3', 'short-answer', 'In your own words, why does the total revenue test say a price rise lowers revenue when demand is elastic?'),
  q('q4', 'true-false', 'True or false: the less elastic side of a market bears more of a tax, whoever pays it.')
]
const FOLLOW_UP: StudyQuestionView = q('q5', 'multiple-choice', 'Demand is elastic and the price rises. What happens to total revenue?', ['It rises', 'It falls'])
const ANSWERS: Record<string, string> = { q1: 'Elastic, because the elasticity is about −1.22', q2: '-1.22', q4: 'true', q5: 'It falls' }
const CITE = { sourceTitle: 'Unit 2 slides — Elasticity and Its Applications (Week 5 lecture deck)', page: 4, quote: 'Demand is elastic when the percentage change in quantity is larger than the percentage change in price.' }

function check(itemId: string, response: string): StudyAnswerResult {
  const written = itemId === 'q3'
  const right = written || response.trim().toLowerCase() === ANSWERS[itemId].toLowerCase()
  return {
    correct: right,
    needsSelfRating: false,
    answer: written ? 'Revenue is price times quantity; when quantity falls by more than price rises, revenue falls.' : ANSWERS[itemId],
    explanation: 'Elasticity is the percentage change in quantity divided by the percentage change in price, both measured at the midpoint, so the sign and size tell you which side of one it falls on.',
    cite: CITE,
    ...(written ? { feedback: 'You covered quantity falling by more than price rises.' } : {}),
    ...(!right && itemId === 'q1' ? { followUp: FOLLOW_UP } : {})
  }
}

export function makeFakeStudyApi(variant: AuditVariant): StudyBridgeApi {
  let o = overview(variant)
  let c = course(variant)
  const mark = (examId: string, blockId: string, done: boolean): StudyOverview => {
    const patch = (b: StudyBlockView): StudyBlockView => (b.id === blockId ? { ...b, done } : b)
    o = { ...o, exams: o.exams.map((e) => (e.id === examId && e.plan ? { ...e, plan: { ...e.plan, blocks: e.plan.blocks.map(patch) } } : e)), agenda: o.agenda.map((a) => (a.examId === examId ? { ...a, block: patch(a.block) } : a)) }
    return o
  }
  return {
    overview: async () => o,
    addExam: async (input) => {
      o = { ...o, error: input.title ? undefined : 'An exam needs a course, a name and a date that is still ahead.' }
      return o
    },
    dismissExam: async (id) => (o = { ...o, exams: o.exams.filter((e) => e.id !== id) }),
    setDailyMinutes: async (m) => (o = { ...o, dailyMinutes: m }),
    markBlock: async (examId, blockId, done) => mark(examId, blockId, done),
    course: async () => c,
    session: async () => ({ course: COURSE, courseType: 'quant', depth: 'plain', minutes: 25, plannedMinutes: 20, topics: [{ topicId: 'm2', title: UNITS[1], level: 'shaky', why: 'forgetting' }], cards: variant === 'unread' ? [] : cards() }),
    answer: async () => c,
    adapt: async () => c,
    guide: async () => (variant === 'unread' ? { course: COURSE, title: COURSE, sections: [], sources: [], leftOut: 0 } : guide()),
    exportSheet: async () => ({ ok: true, pdfPath: `/Users/student/Documents/AutoFill Deliverables/Study/${COURSE}/${COURSE} — Midterm exam 2 cheat sheet.pdf`, docxPath: `/Users/student/Documents/AutoFill Deliverables/Study/${COURSE}/${COURSE} — Midterm exam 2 cheat sheet.docx`, pages: 1 }),
    saveNote: async (n) => (c = { ...c, notes: [...c.notes.filter((x) => x.id !== n.id), { id: n.id || `n${c.notes.length + 1}`, title: n.title || n.body.slice(0, 40), body: n.body, topicId: n.topicId || '*', topicTitle: '', useInAssignments: n.useInAssignments }] }),
    deleteNote: async (n) => (c = { ...c, notes: c.notes.filter((x) => x.id !== n.id) }),
    star: async (s) => ({ starred: s.starred }),
    coursePage: async (name) => coursePage(variant, name),
    practice: async () => practiceView(variant),
    practiceQuiz: async (input) => ({ course: COURSE, ...(input.examId ? { examId: input.examId } : {}), title: 'Midterm exam 2: practice', questions: QUESTIONS, notes: [] }),
    practiceAnswer: async (input) => check(input.itemId, input.response)
  }
}

// ---------------------------------------------------------------- the app around Study (UI v2 shell)

function task(over: Partial<PortalMissionItem> & Pick<PortalMissionItem, 'id' | 'title' | 'course'>): PortalMissionItem {
  return {
    importance: 'standard',
    importanceReason: '',
    bucket: 'task',
    itemType: 'Assignment',
    dueLabel: '',
    summary: '',
    url: 'https://learn.example.edu/d2l/le/content/1/viewContent/2/View',
    selected: true,
    completionMode: 'fill-and-review',
    status: 'pending',
    filledCount: 0,
    totalFields: 0,
    ...over
  }
}

/** What the app reads when a closed upload folder's address lands on the school's error page */
const CLOSED_FOLDER_PAGE = unavailablePage({
  askedUrl: 'https://learn.example.edu/d2l/lms/dropbox/user/folder_submit_files.d2l?db=4410&ou=2210',
  landedUrl: 'https://learn.example.edu/d2l/error/403'
})!

function mission(variant: AuditVariant): PortalMissionPlan {
  const items: PortalMissionItem[] =
    variant === 'empty'
      ? []
      : [
          task({ id: 'mid', title: 'Midterm exam 2 (Units 1–6, in person, bring a calculator)', course: COURSE, dueAt: `${day(7)}T10:00`, workLane: 'student-only', selected: false }),
          task({ id: 'ps5', title: 'Problem Set 5: Elasticity and Tax Incidence (Cengage MindTap, 24 questions)', course: COURSE, dueAt: `${day(0)}T23:59` }),
          task({ id: 'rr4', title: 'Reading response 4', course: COURSE, dueAt: `${day(-1)}T23:59`, selected: false }),
          task({ id: 'ps4', title: 'Problem Set 4', course: COURSE, dueAt: `${day(-5)}T23:59`, status: 'completed', selected: false }),
          task({ id: 'essay', title: 'Primary source essay: Federalist No. 10 and No. 51', course: 'HIST 152', dueAt: `${day(2)}T17:00`, workLane: 'copilot-prep', itemType: 'Essay' }),
          task({ id: 'lab', title: 'Lab 6 pre-lab quiz', course: 'BIO 110', dueAt: `${day(3)}T08:00`, completionMode: 'fill-and-submit' }),
          // Finished and waiting to be checked: answers with an unsure one, and the sources the writing was given
          task({
            id: 'ready',
            title: 'Problem Set 6: Costs of Production (Cengage MindTap, 12 questions)',
            course: COURSE,
            dueAt: `${day(1)}T23:59`,
            completionMode: 'fill-and-submit',
            status: 'ready-review',
            filledCount: 4,
            totalFields: 4,
            result: {
              ranAs: 'fill-and-review',
              heldBack: true,
              filled: 4,
              total: 5,
              prepared: 0,
              submitted: false,
              sources: [{ title: 'Unit 3 slides — Costs of Production (Week 7 lecture deck)', sourceKind: 'slides' }, { title: 'Mankiw, Principles of Economics, Chapter 13', sourceKind: 'textbook' }],
              answers: [
                { label: '1. Marginal cost at 40 units', value: '$12.50', state: 'filled' },
                { label: '2. Average total cost at 40 units', value: '$18.25', state: 'filled' },
                { label: '3. Explain why average cost falls then rises, in your own words and with the shape of the curve', value: 'Fixed costs spread over more units at first, then diminishing returns push marginal cost up past average cost.', state: 'unsure', reason: 'The page did not show this answer as saved' },
                { label: '4. Shut-down rule', value: 'Shut down when price is below average variable cost.', state: 'filled' },
                { label: '5. Is demand elastic or inelastic between $10 and $12?', value: 'Elastic, because the elasticity is about −1.22', state: 'filled' }
              ],
              written: [{ label: '3. Explain why average cost falls then rises, in your own words and with the shape of the curve', text: 'Fixed costs spread over more units at first, then diminishing returns push marginal cost up past average cost.' }],
              finishedAt: NOW.getTime() - 20 * 60_000
            }
          } as Partial<PortalMissionItem> & Pick<PortalMissionItem, 'id' | 'title' | 'course'>),
          // A task that stopped and says why in its own note
          task({ id: 'post', title: 'Discussion post 3', course: 'HIST 152', dueAt: `${day(2)}T09:00`, status: 'flagged', note: 'The page asked for a login code. Sign in on the portal, then start it again.' }),
          // An upload folder the site closed after its end date: its page is the school's error page and
          // the course holds no instructions, so the task stopped and wrote nothing
          task({
            id: 'closed',
            title: 'Quiz 3 work upload',
            course: COURSE,
            dueAt: `${day(-2)}T23:59`,
            itemType: 'Assignment',
            handIn: ['file'],
            workLane: 'copilot-prep',
            status: 'flagged',
            note: unavailablePageNote(CLOSED_FOLDER_PAGE),
            pageUnavailable: { why: CLOSED_FOLDER_PAGE.why }
          }),
          // A graded quiz: the label informs and never blocks
          task({ id: 'quiz', title: 'Chapter 7 graded quiz', course: 'BIO 110', dueAt: `${day(4)}T08:00`, assessment: { kind: 'quiz', proctored: false, signals: ['timer'] }, aiUseRule: 'Generative AI tools are not allowed on graded quizzes.' }),
          task({ id: 'note', title: 'Office hours move to Thursday', course: 'HIST 152', bucket: 'note', url: '' })
        ]
  return { id: 1, portalTitle: 'Learn', portalUrl: 'https://learn.example.edu/d2l/home', scannedAt: NOW.getTime() - 12 * 60_000, pacingMode: 'balanced', status: variant === 'running' ? 'running' : 'awaiting-approval', summary: '', currentItemId: variant === 'running' ? 'ps5' : null, items }
}

/** What the main window's bridge hands the app at start: a made-up student, every list as full as it gets. */
export function fakeState(variant: AuditVariant, theme: string): AutoFillState {
  const keys = { ...DEFAULT_KEYBINDS }
  const newInstall = variant === 'first-run' || variant === 'first-run-ai'
  const classes = newInstall ? [] : [COURSE, 'HIST 152', 'BIO 110'].map((name, i) => ({ id: `c${i}`, name, portalDomain: 'learn.example.edu', courseUrl: '', location: 'course-page', workUrl: 'https://learn.example.edu/d2l/home/1', workLabel: 'Class page', enabled: true, lastCheckedAt: NOW.getTime() - 3_600_000 }))
  return {
    platform: 'darwin',
    apiKey: variant === 'first-run-ai' ? { source: 'none', hint: '' } : { source: 'config', hint: '' },
    profile: '',
    profileName: 'A Student',
    theme,
    accent: 'blue',
    model: 'gemini-3.5-flash',
    answerStyle: 'match-page',
    fillSpeed: 'smooth',
    overlayVisible: true,
    overlayPosition: 'bottom-center',
    operatingMode: 'both',
    showFieldGlow: true,
    autoScrollToField: true,
    autoScrollFullPage: true,
    hideWindowWhileFilling: false,
    deadlineRemindersEnabled: true,
    engagementLogEnabled: false,
    engagementLogCount: 0,
    campusMemory: { routes: 2 },
    backupApiKeys: [],
    keybinds: keys,
    defaultKeybinds: keys,
    writingVoice: {
      strength: 'subtle',
      samples: [],
      metrics: { totalWords: 0, readingTone: '', avgSentenceLength: 0, sentenceLengthVariance: 0, contractionRate: 0, usesEmDashes: false },
      aiSummary: '',
      avoidWords: ['utilize', 'delve'],
      customNotes: '',
      analyzedAt: null,
      learning: { enabled: true, samples: [] }
    },
    // As long as the label field allows (36 characters): the preview cuts it short as Chrome does
    stealthBookmarkLabel: 'Course Reader — Week 13 lecture note',
    stealthBookmarkIcon: null,
    stealthBookmarkTheme: 'chrome-black',
    stealthBookmarkLocked: false,
    browserTransport: variant === 'signed-out' ? 'app-browser' : 'student-browser',
    portalHomeUrl: variant === 'first-run' ? '' : 'https://learn.example.edu/d2l/home',
    schoolSignIn: { state: variant === 'signed-out' ? 'signed-out' : 'signed-in', checking: false },
    courseMap: classes,
    courseContextCounts: {},
    mission: newInstall ? null : mission(variant),
    defaultCompletionMode: 'fill-and-review',
    submitOff: true,
    lastDeliverable: null,
    listening: false,
    status: 'idle',
    running: variant === 'running',
    permissions: { screen: 'granted', accessibility: true },
    history: [],
    logs: [],
    progress:
      variant === 'running'
        ? { active: true, stage: 'filling', title: 'Filling', detail: '', completed: 2, total: 5, where: { step: 'filling', course: 'ECON 210', task: 'Problem Set 5', taskIndex: 1, taskTotal: 1, item: 'Question 3', itemIndex: 3, itemTotal: 10, taskStartedAt: NOW.getTime() - 90_000, stepStartedAt: NOW.getTime() - 20_000 } }
        : { active: false, stage: 'idle', title: '', detail: '', completed: 0, total: 0 },
    portalSources: []
  } as unknown as AutoFillState
}

/** The gate's decisions for a task, newest first: what the app did, and one thing it would not do */
export const AUDIT_ACTION_LOG: AutoFillActionLogEntry[] = [
  { ts: new Date(NOW.getTime() - 25 * 60_000).toISOString(), action: 'final-submit', path: 'submit', mode: 'fill-and-review', outcome: 'refused', reason: 'Review first never hands anything in', label: 'Submit', taskId: 'ready', taskTitle: 'Problem Set 6' },
  { ts: new Date(NOW.getTime() - 26 * 60_000).toISOString(), action: 'answer', path: 'fill', mode: 'fill-and-review', outcome: 'allowed', reason: 'Typing an answer', label: '1. Marginal cost at 40 units', taskId: 'ready', taskTitle: 'Problem Set 6' },
  { ts: new Date(NOW.getTime() - 27 * 60_000).toISOString(), action: 'click', path: 'navigate', mode: 'fill-and-review', outcome: 'allowed', reason: 'A link to the assignment page', label: 'Problem Set 6', taskId: 'ready', taskTitle: 'Problem Set 6' }
]
