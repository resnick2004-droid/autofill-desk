/**
 * Practice for the Study service: units of questions written once per unit (and test format), checked
 * answers, FSRS scheduling, mastery per concept, graded results from the portal, and a practice quiz for
 * each upcoming test. It reads the Course Model and writes only `<baseDir>/study/practice/`.
 *
 * The model is asked only between runs and only through the callers' own getters (`writer`, `grader`), the
 * same ones that keep the student's key out of this file. With none, every unit shows rule-made cards and
 * says why. No `electron` import.
 */
import type { StudyMasteryLevel, StudyAnswerInput, StudyAnswerResult, StudyConceptMasteryView, StudyPracticeCourseView, StudyPracticeQuizView, StudyQuestionView, StudyRecall } from '@copilot/shared'
import type { CourseModel } from '../../course-model/course-model'
import type { CourseKnowledgeIndex } from '../../course-model/concept-types'
import { passageAround } from '../../course-model/concept-distill'
import { topicsOfCourse } from '../study-engine'
import { masteryByConcept, masteryOfConcept } from './concept-mastery'
import { PracticeStore, type CoursePractice } from './practice-store'
import { conceptTiers, NAMED_BONUS, testAboutIsFull, testFocusText } from './test-focus'
import { applyGradedResults, buildQuiz, gradeKey, checkResponse, formatEffects, recordAnswer, statedQuizLength, FORMAT_MIN_SAMPLES, QUIZ_SIZE, type QuizPick } from './practice-session'
import type { PracticeItem, UnitPractice } from './practice-types'
import type { PracticeWriterFn, WrittenGraderFn } from './question-writer'
import type { OutsideSourceService } from '../outside/outside-service'
import { practiceForUnit, unitWithoutModel, type UnitInput } from './unit-practice'

export interface PracticeServiceDeps {
  baseDir: string
  model: CourseModel
  writer?: () => PracticeWriterFn | undefined
  grader?: () => WrittenGraderFn | undefined
  /** Looks up and keeps free outside sources for thin concepts; absent, the view shows none. */
  outside?: OutsideSourceService
  now?: () => number
}

/** Exams whose practice is written ahead, in the background: those this many days away or nearer. */
export const WARM_WITHIN_DAYS = 21

const RATINGS: readonly StudyRecall[] = ['again', 'hard', 'good', 'easy']

export class PracticeService {
  private readonly store: PracticeStore
  /** One change to a course's practice at a time (two at once would each save over the other). */
  private readonly queues = new Map<string, Promise<unknown>>()

  constructor(private readonly deps: PracticeServiceDeps) {
    this.store = new PracticeStore(deps.baseDir)
  }

  private now(): number {
    return this.deps.now ? this.deps.now() : Date.now()
  }

  private serial<T>(course: string, work: () => Promise<T>): Promise<T> {
    const key = course.trim().toLowerCase()
    const run = (this.queues.get(key) ?? Promise.resolve()).then(work)
    this.queues.set(key, run.catch(() => undefined))
    return run
  }

  private inputs(index: CourseKnowledgeIndex, unitKey: string, unitTitle: string, testAbout: string, sources: UnitInput['sourceTexts']): UnitInput {
    return { index, unitKey, unitTitle, sourceTexts: sources, testAbout }
  }

  private sourceTexts(course: string): Map<string, ReturnType<CourseModel['learnableSources']>[number]> {
    return new Map(this.deps.model.learnableSources(course).map((s) => [s.sourceId, s]))
  }

  /**
   * The units' practice, writing what is missing when the model is set up. A unit the model could not be
   * reached for shows rule-made cards now and is asked again next time. Graded results are counted first.
   */
  private ensure(course: string, unitKeys: readonly string[] | null, testAbout: string, useModel: boolean): Promise<{ index: CourseKnowledgeIndex; units: UnitPractice[] } | null> {
    return this.serial(course, async () => {
      const index = this.deps.model.concepts.load(course)
      if (!index) return null
      const now = this.now()
      let data = this.counted(course, index, this.store.load(course))
      const sources = this.sourceTexts(course)
      const write = useModel ? this.deps.writer?.() : undefined
      const units: UnitPractice[] = []
      let changed = false
      for (const t of topicsOfCourse(index)) {
        if (unitKeys && !unitKeys.includes(t.id)) continue
        const u = this.inputs(index, t.id, t.title, testAbout, sources)
        const kept = data.units[t.id]
        let made: UnitPractice
        if (write) {
          try {
            made = await practiceForUnit(u, write, kept, now)
          } catch {
            made = kept && kept.asked ? kept : unitWithoutModel(u, now)
          }
        } else {
          made = kept?.asked ? kept : unitWithoutModel(u, now)
        }
        // What a unit shows without the model is kept too, so its cards can be answered; the model's answer replaces it
        if (made !== kept && (made.asked || !kept || kept.hash !== made.hash)) {
          data = { ...data, units: { ...data.units, [t.id]: made } }
          changed = true
        }
        units.push(made)
      }
      if (changed) this.store.save(course, data)
      return { index, units }
    })
  }

  /** Graded results not yet counted move mastery once; saved when anything moved. */
  private counted(course: string, index: CourseKnowledgeIndex, data: CoursePractice): CoursePractice {
    const results = index.results ?? []
    if (results.length === 0) return data
    const linkConcepts = (key: string): readonly string[] => index.links?.find((l) => l.key === key)?.conceptIds ?? []
    const applied = applyGradedResults(data, results, linkConcepts, this.now())
    if (applied.moved > 0) this.store.save(course, applied.data)
    return applied.data
  }

  /**
   * How well each concept is known and which graded results moved mastery, for Courses. Counts the grades not
   * yet counted first, like every other reading of practice; it writes no question and asks no model.
   */
  standing(course: string): { levelOf: (conceptId: string) => StudyMasteryLevel; fedResultKeys: Set<string> } {
    const index = this.deps.model.concepts.load(course)
    if (!index) return { levelOf: () => 'unseen', fedResultKeys: new Set() }
    const data = this.counted(course, index, this.store.load(course))
    const cards = Object.values(data.cards)
    const now = this.now()
    const applied = new Set(data.applied)
    return {
      levelOf: (id) => masteryOfConcept(id, cards, now).level,
      fedResultKeys: new Set((index.results ?? []).filter((r) => applied.has(gradeKey(r))).map((r) => r.key))
    }
  }

  private titleOfConcept(index: CourseKnowledgeIndex, id: string): { title: string; unit: string } {
    const e = index.entries.find((x) => x.id === id)
    return { title: e?.title ?? id, unit: e?.unitTitle ?? '' }
  }

  private conceptView(index: CourseKnowledgeIndex, data: CoursePractice, id: string): StudyConceptMasteryView {
    const m = masteryOfConcept(id, Object.values(data.cards), this.now())
    const t = this.titleOfConcept(index, id)
    return { conceptId: id, title: t.title, unitTitle: t.unit, level: m.level, retrievability: m.retrievability }
  }

  private questionView(index: CourseKnowledgeIndex, item: PracticeItem, unitTitle: string, why: QuizPick['why']): StudyQuestionView {
    return { id: item.id, unitTitle, conceptTitle: this.titleOfConcept(index, item.conceptId).title, format: item.format, stem: item.stem, ...(item.choices ? { choices: item.choices } : {}), madeBy: item.madeBy, why }
  }

  /** When each answer was given, across the courses named (the habit's streak and minutes read it). */
  answerTimes(courses: readonly string[]): number[] {
    return courses.flatMap((c) => this.store.load(c).log.map((l) => l.at))
  }

  /** What the student has: mastery of every concept, what each unit's practice came to, and which formats suit them. */
  async practice(course: string): Promise<StudyPracticeCourseView> {
    const got = await this.ensure(course, null, '', false)
    if (!got) return { course, answered: 0, dueNow: 0, grades: [], outside: [], concepts: [], units: [], formats: [] }
    void this.deps.outside?.refresh(course, got.index)
    const data = this.store.load(course)
    const cards = Object.values(data.cards)
    const now = this.now()
    const scheduled = cards.map((c) => new Date(c.due).getTime()).filter((t) => Number.isFinite(t))
    const later = scheduled.filter((t) => t > now)
    const ids = [...new Set(got.units.flatMap((u) => u.items.map((i) => i.conceptId)))]
    return {
      course: got.index.courseName,
      answered: data.log.length,
      dueNow: scheduled.filter((t) => t <= now).length,
      ...(later.length > 0 ? { nextReviewAt: new Date(Math.min(...later)).toISOString() } : {}),
      grades: [...(got.index.results ?? [])].sort((a, b) => b.gradedAt.localeCompare(a.gradedAt)).map((r) => ({ title: r.title, earned: r.earned, possible: r.possible, gradedAt: r.gradedAt })),
      // Kept look-ups only; a pass for the rest runs in the background and the page asks again while it does
      outside: this.deps.outside?.view(course, got.index) ?? [],
      ...(this.deps.outside?.looking(course) ? { outsideLooking: true } : {}),
      concepts: masteryByConcept(ids, cards, this.now()).map((m) => ({ ...this.conceptView(got.index, data, m.conceptId), retrievability: m.retrievability, level: m.level })),
      units: got.units.map((u) => ({
        unitId: u.unitKey,
        title: u.unitTitle,
        questions: u.items.length,
        checked: u.items.filter((i) => i.madeBy === 'model').length,
        droppedNoAnchor: u.droppedNoAnchor,
        droppedOther: u.droppedOther,
        ...(u.note ? { note: u.note } : {})
      })),
      formats: formatEffects(data.log)
        .filter((e) => e.recalls >= FORMAT_MIN_SAMPLES)
        .map((e) => ({ format: e.format, recalls: e.recalls, weight: Math.round(e.weight * 100) / 100 }))
    }
  }

  /**
   * A quiz for a test: the unit topics the exam's plan covers (the whole course when it has none), written in the
   * test's own format when the model is set up. The exam's concepts come from its Course Model link.
   */
  async quiz(input: { course: string; exam?: { id: string; title: string; unitKeys: readonly string[] }; unitId?: string; size?: number }): Promise<StudyPracticeQuizView> {
    const link = input.exam ? this.deps.model.linkFor(input.course, `exam:${input.exam.id}`) : null
    const testAbout = input.exam ? [input.exam.title, link?.about ?? ''].filter(Boolean).join('. ') : ''
    const unitKeys = input.unitId ? [input.unitId] : input.exam && input.exam.unitKeys.length > 0 ? input.exam.unitKeys : null
    const got = await this.ensure(input.course, unitKeys, testAbout, true)
    if (!got) return { course: input.course, ...(input.exam ? { examId: input.exam.id } : {}), title: input.exam ? `${input.exam.title}: practice` : 'Practice', questions: [], notes: [] }
    const data = this.store.load(input.course)
    const items = got.units.flatMap((u) => u.items)
    // A test that states its length is practised at that length
    const statedLength = statedQuizLength(got.units)
    // What the test is about: its own words, and its linked reading when the page says little
    const sources = this.sourceTexts(input.course)
    const reading = (link?.sourceIds ?? []).flatMap((id) => (sources.get(id) ? [sources.get(id)!.text] : []))
    const focus = testFocusText(testAbout, reading)
    const named = new Set(link?.conceptIds ?? [])
    // A page that says little about its test (its reading fills in) is practised on the whole of its units, the concepts it names first
    const thin = !testAboutIsFull(testAbout)
    const titles = new Map(got.index.entries.map((e) => [e.id, e.title] as const))
    const tiers = new Map([...conceptTiers(got.index.entries.map((e) => ({ id: e.id, title: e.title })), focus)].map(([id, t]) => [id, t + (named.has(id) ? NAMED_BONUS : 0)]))
    const size = Math.min(30, Math.max(3, Math.round(input.size ?? statedLength ?? QUIZ_SIZE)))
    const picks = buildQuiz({ items, data, conceptIds: thin ? [] : [...named], nowMs: this.now(), size, tiers, titles })
    // A test whose concepts hold no question yet is practised on its units' questions instead
    const chosen = picks.length > 0 || !named.size ? picks : buildQuiz({ items, data, conceptIds: [], nowMs: this.now(), size, tiers, titles })
    const unitOf = new Map(got.units.flatMap((u) => u.items.map((i) => [i.id, u.unitTitle] as const)))
    return {
      course: got.index.courseName,
      ...(input.exam ? { examId: input.exam.id } : {}),
      title: input.exam ? `${input.exam.title}: practice` : `${got.index.courseName}: practice`,
      questions: chosen.map((p) => this.questionView(got.index, p.item, unitOf.get(p.item.id) ?? '', p.why)),
      notes: [...new Set(got.units.filter((u) => u.items.some((i) => chosen.some((c) => c.item.id === i.id))).flatMap((u) => (u.note ? [u.note] : [])))]
    }
  }

  /** Practice for exams about to happen is written ahead, without the student waiting (the caller does not await it). */
  warm(course: string, exams: ReadonlyArray<{ id: string; title: string; unitKeys: readonly string[] }>): void {
    for (const exam of exams) void this.quiz({ course, exam }).catch(() => undefined)
  }

  private findItem(course: string, itemId: string): { item: PracticeItem; unit: UnitPractice } | null {
    const data = this.store.load(course)
    for (const unit of Object.values(data.units)) {
      const item = unit.items.find((i) => i.id === itemId)
      if (item) return { item, unit }
    }
    return null
  }

  /**
   * Checks one answer and moves the question's card. A written answer is graded by the model against
   * the passage it is quoted from; with no model, or when it cannot be reached, the student rates it
   * themself (`needsSelfRating`) and nothing is recorded until they do. A miss gets the explanation, the
   * quote, and one more question on the same concept.
   */
  async answer(input: StudyAnswerInput): Promise<StudyAnswerResult> {
    const found = this.findItem(input.course, input.itemId)
    const index = this.deps.model.concepts.load(input.course)
    if (!found || !index) return { correct: false, needsSelfRating: false, answer: '', explanation: 'That question is no longer there.', cite: { sourceTitle: '', quote: '' } }
    const { item } = found
    const cite = { sourceTitle: item.sourceTitle, ...(item.page ? { page: item.page } : {}), quote: item.anchor }
    const shown = { answer: item.answer, explanation: item.explanation || item.anchor, cite }
    let correct = checkResponse(item, input.response)
    let feedback: string | undefined
    const rated = RATINGS.find((r) => r === input.selfRating)
    if (correct === null) {
      if (rated) correct = rated !== 'again'
      else {
        const grader = this.deps.grader?.()
        const source = this.deps.model.learnableSources(input.course).find((s) => s.sourceId === item.sourceId)
        const grade = grader && source ? await grader(item, input.response, passageAround(source.text, item.anchor, 600) || item.anchor).catch(() => null) : null
        if (!grade) return { correct: null, needsSelfRating: true, ...shown }
        correct = grade.correct
        feedback = grade.feedback || undefined
      }
    }
    const right = correct
    const data = await this.serial(input.course, async () => {
      const next = recordAnswer(this.store.load(input.course), item, right, rated, this.now())
      this.store.save(input.course, next)
      return next
    })
    const followUp = right ? undefined : this.followUpFor(index, data, item)
    return { correct: right, needsSelfRating: false, ...shown, ...(feedback ? { feedback } : {}), concept: this.conceptView(index, data, item.conceptId), ...(followUp ? { followUp } : {}) }
  }

  /** Another question on the concept just missed, one the student has not answered yet when there is one. */
  private followUpFor(index: CourseKnowledgeIndex, data: CoursePractice, missed: PracticeItem): StudyQuestionView | undefined {
    const answered = new Set(data.log.map((l) => l.itemId))
    const same = Object.values(data.units).flatMap((u) => u.items.filter((i) => i.conceptId === missed.conceptId && i.id !== missed.id).map((item) => ({ item, unit: u.unitTitle })))
    const next = same.find((x) => !answered.has(x.item.id)) ?? same[0]
    return next ? this.questionView(index, next.item, next.unit, 'forgotten') : undefined
  }
}
