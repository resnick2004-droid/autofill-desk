/**
 * Adaptive Learner Profile & Mastery Tracker (PLAN.md S3, portal/study/learner-profile.ts): the
 * kind of course from its knowledge entries, spaced-repetition mastery and its decay, what to
 * study next, the format mix per kind of course and per click. Invented data; a temp folder for
 * the store; zero network/API use.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { KnowledgeItemKind } from '../../electron/services/autofill/portal/study/course-knowledge-store'
import {
  adaptCourse,
  applyAdaptation,
  courseProfileOf,
  courseTypeOf,
  defaultPrefs,
  dueAtOf,
  emptyProfile,
  formatsFor,
  levelOf,
  masterySummary,
  recordAnswer,
  recordRecall,
  retentionOf,
  sessionRecipe,
  studyQueue,
  unseenTopic,
  EASE_MIN,
  MAX_INTERVAL_DAYS,
  MAX_SESSION_MINUTES,
  MIN_SESSION_MINUTES,
  RETENTION_WHEN_DUE,
  type Recall,
  type TopicMastery
} from '../../electron/services/autofill/portal/study/learner-profile'
import { LearnerProfileStore } from '../../electron/services/autofill/portal/study/learner-profile-store'
import type { TestSuite } from './suites'

const DAY = 86_400_000
const T0 = new Date(2031, 2, 3, 9, 0).getTime()
const kinds = (counts: Partial<Record<KnowledgeItemKind, number>>): Array<{ kind: KnowledgeItemKind }> =>
  Object.entries(counts).flatMap(([kind, n]) => Array.from({ length: n as number }, () => ({ kind: kind as KnowledgeItemKind })))

function courseTypeCases(): void {
  assert.equal(courseTypeOf(kinds({ formula: 6, 'worked-example': 4, definition: 8, concept: 3 })).type, 'quant', 'formulas and worked problems weigh double')
  assert.equal(courseTypeOf(kinds({ argument: 9, definition: 5, concept: 4 })).type, 'seminar')
  assert.equal(courseTypeOf(kinds({ definition: 14, concept: 9, argument: 2, formula: 1 })).type, 'memorization')
  assert.equal(courseTypeOf(kinds({ formula: 3, argument: 3, definition: 6 })).type, 'mixed', 'no kind holds enough of it')
  assert.equal(courseTypeOf(kinds({ formula: 3, 'exam-topic': 20 })).type, 'mixed', 'too few telling entries to say')
  assert.equal(courseTypeOf([]).type, 'mixed')
  assert.equal(courseTypeOf(kinds({ formula: 5, argument: 5 })).type, 'mixed', 'two kinds holding as much as each other')
  assert.equal(courseTypeOf(kinds({ formula: 6, argument: 5 })).type, 'quant')
  // At the line: 9 of 20 points is 45%, 8 of 20 is not
  assert.equal(courseTypeOf(kinds({ argument: 3, formula: 3, definition: 3, concept: 3 })).type, 'mixed')
  assert.equal(courseTypeOf(kinds({ definition: 9, formula: 3, argument: 2, 'worked-example': 1 })).type, 'mixed', '9 of 21')
  assert.equal(courseTypeOf(kinds({ definition: 9, formula: 3, argument: 2, concept: 1 })).type, 'memorization', '10 of 20')
  const read = courseTypeOf(kinds({ formula: 5, argument: 5, definition: 10 }))
  assert.ok(Math.abs(read.shares.quant + read.shares.seminar + read.shares.memorization - 1) < 1e-9)
  assert.equal(read.entries, 20)
}

/** A topic after answers given `gapDays` apart, starting at T0. */
function after(answers: Recall[], gapDays = 0): { m: TopicMastery; at: number } {
  let m = unseenTopic('t')
  let at = T0
  for (const [i, a] of answers.entries()) {
    if (i > 0) at += (gapDays || m.intervalDays) * DAY
    m = recordRecall(m, a, at)
  }
  return { m, at }
}

function masteryCases(): void {
  const fresh = unseenTopic('t')
  assert.equal(levelOf(fresh, T0), 'unseen')
  assert.equal(retentionOf(fresh, T0), 0)
  assert.equal(dueAtOf(fresh), undefined)

  // Right answers push the next look further away each time
  const one = after(['good'])
  assert.deepEqual([one.m.intervalDays, one.m.streak, levelOf(one.m, one.at)], [1, 1, 'shaky'], 'one right answer is not yet solid')
  const two = after(['good', 'good'])
  assert.deepEqual([two.m.intervalDays, two.m.streak, levelOf(two.m, two.at)], [3, 2, 'solid'])
  const three = after(['good', 'good', 'good'])
  assert.ok(three.m.intervalDays > 6 && three.m.intervalDays < 8, String(three.m.intervalDays))
  const four = after(['good', 'good', 'good', 'good'])
  assert.ok(four.m.intervalDays > three.m.intervalDays * 2)
  assert.equal(dueAtOf(two.m), two.at + 3 * DAY)
  // Easy goes further than good, hard less far
  assert.ok(after(['good', 'good', 'easy']).m.intervalDays > three.m.intervalDays)
  assert.ok(after(['good', 'good', 'hard']).m.intervalDays < three.m.intervalDays)
  assert.ok(after(['good', 'good', 'hard']).m.ease < three.m.ease)

  // Decay: what is not looked at again fades
  assert.equal(retentionOf(two.m, two.at), 1)
  assert.ok(Math.abs(retentionOf(two.m, two.at + 3 * DAY) - RETENTION_WHEN_DUE) < 1e-9, 'when the next look is due')
  assert.ok(retentionOf(two.m, two.at + 9 * DAY) < retentionOf(two.m, two.at + 3 * DAY))
  assert.equal(levelOf(two.m, two.at + 3 * DAY), 'solid', 'still solid on the day it is due')
  assert.equal(levelOf(two.m, two.at + 12 * DAY), 'shaky', 'solid, then left four times as long as planned: shaky again')
  assert.equal(levelOf(four.m, four.at + 12 * DAY), 'solid', 'a topic known for longer fades more slowly')

  // A wrong answer brings it back and is remembered as a lapse
  const lapsed = recordRecall(four.m, 'again', four.at + DAY)
  assert.deepEqual([lapsed.streak, lapsed.intervalDays, lapsed.lapses, levelOf(lapsed, four.at + DAY)], [0, 1, 1, 'shaky'])
  assert.ok(lapsed.ease < four.m.ease)
  assert.equal(recordRecall(unseenTopic('t'), 'again', T0).lapses, 0, 'never known is not a lapse')
  let worn = fresh
  for (let i = 0; i < 12; i++) worn = recordRecall(worn, 'again', T0 + i * DAY)
  assert.equal(worn.ease, EASE_MIN, 'the ease has a floor')
  assert.equal(after(Array(20).fill('easy') as Recall[]).m.intervalDays, MAX_INTERVAL_DAYS, 'the interval has a ceiling')
}

function queueCases(): void {
  const now = T0 + 20 * DAY
  const seenAt = (answers: Recall[], daysAgo: number): TopicMastery => {
    let m = unseenTopic('x')
    for (const a of answers) m = recordRecall(m, a, now - daysAgo * DAY)
    return m
  }
  const mastery: Record<string, TopicMastery> = {
    // solid and not due: looked at yesterday, interval 3
    fresh: { ...seenAt(['good', 'good'], 1), topicId: 'fresh' },
    // solid but due today
    due: { ...seenAt(['good', 'good'], 3), topicId: 'due' },
    // shaky and overdue: one right answer, six days ago
    fading: { ...seenAt(['good'], 6), topicId: 'fading' },
    // lapsed and overdue as long
    lapsed: { ...recordRecall(seenAt(['good', 'good'], 6), 'again', now - 6 * DAY), topicId: 'lapsed' },
    // shaky, wrong an hour ago: not due yet
    justMissed: { ...seenAt(['again'], 0.04), topicId: 'justMissed' }
  }
  const order = ['fresh', 'new1', 'due', 'fading', 'new2', 'lapsed', 'justMissed']
  const queue = studyQueue(order, mastery, now)
  assert.deepEqual(queue.map((q) => q.topicId), ['lapsed', 'fading', 'new1', 'new2', 'due', 'justMissed', 'fresh'])
  assert.deepEqual(queue.map((q) => q.why), ['forgetting', 'forgetting', 'new', 'new', 'due', 'keep-fresh', 'keep-fresh'])
  assert.deepEqual(queue.map((q) => q.level), ['shaky', 'shaky', 'unseen', 'unseen', 'solid', 'shaky', 'solid'])
  assert.deepEqual(studyQueue(order, mastery, now, 3).map((q) => q.topicId), ['lapsed', 'fading', 'new1'])
  assert.deepEqual(masterySummary(order, mastery, now), { unseen: 2, shaky: 3, solid: 2 })
  // A week on with nothing studied, the solid ones have faded and stand with the forgotten
  const later = studyQueue(order, mastery, now + 14 * DAY)
  assert.deepEqual(later.slice(0, 5).map((q) => q.why), Array(5).fill('forgetting'))
  assert.deepEqual(masterySummary(order, mastery, now + 14 * DAY), { unseen: 2, shaky: 5, solid: 0 })
  assert.deepEqual(studyQueue([], {}, now), [])
  // Less remembered goes first even when the other lapsed before; the lapse only settles a tie
  const faded: Record<string, TopicMastery> = { lapsed: { ...mastery.lapsed, lastAt: now - 3 * DAY }, fading: mastery.fading }
  assert.deepEqual(studyQueue(['lapsed', 'fading'], faded, now).map((q) => q.topicId), ['fading', 'lapsed'])
  // A topic may be called anything
  const odd = studyQueue(['constructor', '__proto__', 'toString'], {}, now)
  assert.deepEqual(odd.map((q) => [q.topicId, q.level]), [['constructor', 'unseen'], ['__proto__', 'unseen'], ['toString', 'unseen']])
  assert.deepEqual(masterySummary(['constructor', 'valueOf'], {}, now), { unseen: 2, shaky: 0, solid: 0 })
}

function formatCases(): void {
  const share = (r: ReturnType<typeof sessionRecipe>, f: string): number => r.mix.find((m) => m.format === f)?.share ?? 0
  // Each kind of course starts from its own mix
  const quant = sessionRecipe('quant')
  assert.deepEqual(quant.mix.map((m) => m.format), ['worked-example', 'practice-problem', 'explain'])
  assert.equal(sessionRecipe('seminar').mix[0].format, 'explain')
  assert.ok(share(sessionRecipe('seminar'), 'compare-arguments') === 0.4 && share(sessionRecipe('seminar'), 'flashcard') === 0)
  assert.equal(sessionRecipe('memorization').mix[0].format, 'flashcard')
  assert.ok(share(sessionRecipe('memorization'), 'worked-example') === 0 && share(sessionRecipe('memorization'), 'practice-problem') === 0)
  for (const t of ['quant', 'seminar', 'memorization', 'mixed'] as const) {
    const r = sessionRecipe(t)
    assert.ok(Math.abs(r.mix.reduce((a, m) => a + m.share, 0) - 1) < 0.01, t)
    assert.deepEqual([r.depth, r.sessionMinutes], ['standard', 25])
  }

  // One click bends it
  let prefs = defaultPrefs()
  prefs = applyAdaptation(prefs, 'example')
  assert.ok(share(sessionRecipe('quant', prefs), 'worked-example') > share(quant, 'worked-example'))
  assert.ok(share(sessionRecipe('seminar', prefs), 'compare-arguments') > 0.4, 'an example in a seminar is two arguments side by side')
  prefs = applyAdaptation(defaultPrefs(), 'quiz-me')
  assert.ok(share(sessionRecipe('quant', prefs), 'practice-problem') > share(quant, 'practice-problem'), 'being asked, in a problem course, is a problem to solve')
  assert.ok(share(sessionRecipe('memorization', prefs), 'quiz') > 0.3)
  prefs = applyAdaptation(defaultPrefs(), 'simpler')
  assert.equal(sessionRecipe('quant', prefs).depth, 'plain')
  assert.ok(share(sessionRecipe('quant', prefs), 'explain') > share(quant, 'explain'))
  // Clicks add up, to a limit
  let many = defaultPrefs()
  for (let i = 0; i < 9; i++) many = applyAdaptation(many, 'quiz-me')
  assert.equal(many.moreQuizzes, 3)
  // Session length: a quarter at a time, in fives, inside its limits
  assert.equal(applyAdaptation(defaultPrefs(), 'longer').sessionMinutes, 30)
  assert.equal(applyAdaptation(defaultPrefs(), 'shorter').sessionMinutes, 20)
  let long = defaultPrefs()
  for (let i = 0; i < 20; i++) long = applyAdaptation(long, 'longer')
  assert.equal(long.sessionMinutes, MAX_SESSION_MINUTES)
  let shortest = defaultPrefs()
  for (let i = 0; i < 20; i++) shortest = applyAdaptation(shortest, 'shorter')
  assert.equal(shortest.sessionMinutes, MIN_SESSION_MINUTES)
  assert.equal(sessionRecipe('mixed', long).sessionMinutes, MAX_SESSION_MINUTES)
  assert.deepEqual(applyAdaptation(many, 'reset'), defaultPrefs())

  // Per topic: explained and shown when new, shown then asked when shaky, only asked when solid
  assert.deepEqual(formatsFor('quant', 'unseen'), ['explain', 'worked-example', 'practice-problem'])
  assert.deepEqual(formatsFor('quant', 'shaky'), ['worked-example', 'practice-problem'])
  assert.deepEqual(formatsFor('quant', 'solid'), ['practice-problem'])
  assert.deepEqual(formatsFor('memorization', 'unseen'), ['explain', 'flashcard'])
  assert.deepEqual(formatsFor('memorization', 'solid'), ['quiz', 'flashcard'])
  assert.deepEqual(formatsFor('seminar', 'shaky'), ['compare-arguments', 'quiz'])
  assert.equal(formatsFor('seminar', 'unseen', applyAdaptation(defaultPrefs(), 'quiz-me'))[0], 'quiz', '"Quiz me" asks first, even on something new')
  // Every format a topic is given has its share of that kind of course's sitting
  for (const t of ['quant', 'seminar', 'memorization', 'mixed'] as const) {
    for (const level of ['unseen', 'shaky', 'solid'] as const) {
      for (const f of formatsFor(t, level)) assert.ok(share(sessionRecipe(t), f) > 0, `${t} ${level} ${f}`)
    }
  }
  assert.deepEqual(formatsFor('mixed', 'unseen'), ['explain', 'worked-example', 'flashcard'])
  assert.ok(formatsFor('quant', 'solid', applyAdaptation(defaultPrefs(), 'example')).includes('worked-example'), '"Example" shows one even on a solid topic')
}

function profileCases(dir: string): void {
  const store = new LearnerProfileStore(dir)
  assert.deepEqual(store.load(T0), emptyProfile(T0))
  let profile = store.load(T0)
  profile = recordAnswer(profile, 'BIO 110', 'cells', 'good', T0)
  profile = recordAnswer(profile, 'bio 110 ', 'cells', 'good', T0 + DAY)
  profile = recordAnswer(profile, 'BIO 110', 'energy', 'again', T0 + DAY)
  profile = adaptCourse(profile, 'BIO 110', 'quiz-me', T0 + DAY)
  profile = adaptCourse(profile, 'HIS 201', 'longer', T0 + DAY)
  const bio = courseProfileOf(profile, 'BIO 110')
  assert.deepEqual(Object.keys(profile.courses), ['bio 110', 'his 201'], 'one course whatever the spacing or capitals of its name')
  assert.equal(levelOf(bio.mastery.cells, T0 + DAY), 'solid')
  assert.equal(levelOf(bio.mastery.energy, T0 + DAY), 'shaky')
  assert.equal(bio.prefs.moreQuizzes, 1)
  assert.equal(courseProfileOf(profile, 'HIS 201').prefs.sessionMinutes, 30)
  assert.deepEqual(courseProfileOf(profile, 'Unknown 1').mastery, {})
  assert.ok(store.save(profile))
  assert.deepEqual(store.load(T0), profile)
  writeFileSync(store.filePath(), '[]', 'utf8')
  assert.deepEqual(store.load(T0), emptyProfile(T0), 'a damaged file is an empty profile')

  // A course or a topic may be called anything
  let odd = recordAnswer(emptyProfile(T0), 'constructor', '__proto__', 'good', T0)
  odd = recordAnswer(odd, 'constructor', '__proto__', 'good', T0 + DAY)
  odd = recordAnswer(odd, 'constructor', 'toString', 'again', T0 + DAY)
  const oddCourse = courseProfileOf(odd, 'constructor')
  assert.deepEqual([oddCourse.mastery['__proto__'].seen, oddCourse.mastery['__proto__'].streak, oddCourse.mastery.toString.seen], [2, 2, 1])
  assert.equal(levelOf(oddCourse.mastery['__proto__'], T0 + DAY), 'solid')
  assert.ok(store.save(odd))
  assert.deepEqual(courseProfileOf(store.load(T0), 'constructor').mastery['__proto__'].streak, 2)
  assert.deepEqual(courseProfileOf(emptyProfile(T0), 'toString').mastery, {})

  // A hand-edited file: parts that make no sense read as their defaults and nothing later throws
  writeFileSync(
    store.filePath(),
    JSON.stringify({
      version: 1,
      updatedAt: 'yesterday',
      courses: {
        'bio 110': { course: 'BIO 110' },
        'his 201': { prefs: { sessionMinutes: 'long', moreQuizzes: 99, simpler: 'yes' }, mastery: { ok: { seen: 2, streak: 2, lapses: 0, intervalDays: 3, ease: 2.3, lastAt: T0 }, nan: { seen: 1, streak: 1, intervalDays: null, ease: null, lastAt: null }, text: 'x', odd: { seen: 3, streak: 9, lapses: -1, intervalDays: 1e9, ease: 99, lastAt: T0 } } },
        broken: 7
      }
    }),
    'utf8'
  )
  const mended = store.load(T0)
  assert.deepEqual(Object.keys(mended.courses), ['bio 110', 'his 201'])
  assert.equal(mended.updatedAt, T0)
  assert.deepEqual(courseProfileOf(mended, 'BIO 110'), { course: 'BIO 110', prefs: defaultPrefs(), mastery: {} })
  const his = courseProfileOf(mended, 'HIS 201')
  assert.deepEqual(his.prefs, { sessionMinutes: 25, simpler: false, moreExamples: 0, moreQuizzes: 3 })
  assert.deepEqual(Object.keys(his.mastery), ['ok', 'odd'], 'a row with no time of its last look is dropped')
  assert.deepEqual([his.mastery.odd.streak, his.mastery.odd.lapses, his.mastery.odd.intervalDays, his.mastery.odd.ease], [3, 0, 120, 2.8])
  const used = adaptCourse(recordAnswer(mended, 'BIO 110', 'cells', 'good', T0), 'BIO 110', 'longer', T0)
  assert.equal(courseProfileOf(used, 'BIO 110').prefs.sessionMinutes, 30)
  const queue = studyQueue(['ok', 'nan', 'odd'], his.mastery, T0 + 5 * DAY)
  assert.ok(queue.every((q) => Number.isFinite(q.retention)))
  assert.ok(Math.abs(sessionRecipe('mixed', his.prefs).mix.reduce((a, m) => a + m.share, 0) - 1) < 0.01)
}

export const suite: TestSuite = {
  name: 'learner profile (S3: course type, mastery decay, study queue, format adaptation)',
  run: async (ctx) => {
    const dir = mkdtempSync(join(tmpdir(), 'af-learner-profile-'))
    try {
      ctx.step?.('course type')
      courseTypeCases()
      ctx.step?.('mastery')
      masteryCases()
      ctx.step?.('queue')
      queueCases()
      ctx.step?.('formats')
      formatCases()
      ctx.step?.('profile store')
      profileCases(dir)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
    console.log('  ✓ learner profile: course type from knowledge kinds, spaced repetition and decay, study queue, format mix and one-click adaptation, store')
  }
}
