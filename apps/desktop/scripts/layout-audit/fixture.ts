/**
 * A made-up student for the Study layout audit: an in-memory stand-in for the Study bridge with
 * long names, a long formula and every kind of card, so each screen is drawn at its fullest.
 * Nothing here is real coursework.
 */
import type { StudyBlockView, StudyBridgeApi, StudyCardView, StudyCourseView, StudyExamView, StudyGuideView, StudyNoteView, StudyOverview } from '@copilot/shared'

export type AuditVariant = 'full' | 'empty' | 'unread'

const TODAY = '2031-03-03'
const COURSE = 'ECON 210 — Principles of Microeconomics (Section 351, Spring)'
const UNITS = ['Unit 1: Supply and Demand', 'Unit 2: Elasticity and Its Applications to Tax Incidence', 'Unit 3: Costs of Production', 'Unit 4: Perfect Competition', 'Unit 5: Monopoly and Antitrust Policy', 'Unit 6: Externalities']

const day = (n: number): string => {
  const d = new Date(2031, 2, 3 + n)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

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
    { id: 'e1', course: COURSE, title: 'Midterm exam 2 (Units 1–6, in person, bring a calculator)', at: `${day(7)}T10:00`, kind: 'exam', source: 'checklist', weight: 0.25, weightFrom: 'Midterm exams', daysLeft: 2, plan },
    // Two quizzes the course closes together are one sitting, found in the course's own data
    { id: 'e2', course: 'HIST 152', title: 'Week 13: Quiz + Week 15: Quiz', at: `${day(9)}T23:59`, kind: 'quiz', source: 'course', weight: 0.018, weightFrom: 'Weekly quizzes', daysLeft: 9, plan: { short: false, doneMinutes: 0, totalMinutes: 60, blocks: [{ id: 'q1', day: day(8), kind: 'final-review', minutes: 60, topicIds: ['*'], topics: ['Week 13: Quiz + Week 15: Quiz'], done: false }] } },
    { id: 'e3', course: 'BIO 110', title: 'Final exam', at: `${day(40)}T08:30`, kind: 'exam', source: 'manual', weight: 0.4, daysLeft: 40, plan: null }
  ]
}

function overview(variant: AuditVariant): StudyOverview {
  if (variant === 'empty') return { today: TODAY, dailyMinutes: 60, exams: [], agenda: [], courses: [] }
  const all = exams()
  const agenda = all[0].plan!.blocks.filter((b) => b.day === TODAY).map((block) => ({ examId: 'e1', examTitle: all[0].title, course: COURSE, block }))
  return { today: TODAY, dailyMinutes: 60, exams: all, agenda, courses: [COURSE, 'HIST 152', 'BIO 110', 'PHIL 230 — Social and Political Philosophy'] }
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
    star: async (s) => ({ starred: s.starred })
  }
}
