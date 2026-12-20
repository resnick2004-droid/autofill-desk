/**
 * The Study side as one service (PLAN.md S5): what the Study tab asks for, answered from the
 * local stores. It joins the pieces built before it and adds nothing of its own to decide:
 *
 *   exams and day-by-day plans   study-planner.ts + study-timeline-store.ts          (S2)
 *   which courses                study-courses.ts: the checklist's and every course the app read
 *   what the student knows       learner-profile.ts + learner-profile-store.ts       (S3)
 *   what the course says         course-model/concept-store.ts, filled from the course   (S1)
 *                                 the app already read and saved (no new reading)
 *   sessions and the cheat sheet study-engine.ts + study-export.ts                   (S4)
 *
 * Nothing here reads the portal or calls a model: a course's knowledge is distilled from the
 * material the app already saved for it (the courses Automate worked on), when Study is opened.
 * No `electron` import: the caller hands in the app-data folder, the saved courses, the checklist
 * and where files go, so the tests run it on a temp folder.
 */
import type {
  StudyAdaptation,
  StudyBlockView,
  StudyCardView,
  StudyCourseView,
  StudyExamInput,
  StudyExamView,
  StudyGuideView,
  StudyNoteInput,
  StudyAnswerInput,
  StudyAnswerResult,
  CoursePageView,
  StudyOverview,
  StudyPracticeCourseView,
  StudyPracticeQuizView,
  StudyRecall,
  StudySessionView,
  StudySheetFiles
} from '@copilot/shared'
import type { CourseModel } from '../course-model/course-model'
import { SYLLABUS_TITLE_RE } from '../course/course-select'
import { type CourseKnowledgeIndex, type KnowledgeCitation, type ModelDistillerFn } from '../course-model/concept-types'
import type { ConceptStore } from '../course-model/concept-store'
import { adaptCourse, courseProfileOf, courseTypeOf, masterySummary, recordAnswer, studyQueue, MAX_SESSION_MINUTES, MIN_SESSION_MINUTES } from './learner-profile'
import { LearnerProfileStore } from './learner-profile-store'
import { buildCheatSheet, buildStudySession, entriesOfTopic, noteTopicId, sourceTagOf, topicIdOf, topicsOfCourse, WHOLE_COURSE_TOPIC, type CheatSheet } from './study-engine'
import { exportCheatSheet } from './study-export'
import {
  agendaFor,
  dayOf,
  daysBetween,
  manualExam,
  markBlock,
  planProgress,
  syncTimeline,
  type ExamChecklistItem,
  type StudyBlock,
  type StudyExam,
  type StudyPlan,
  type StudyTimeline,
  type StudyTopic
} from './study-planner'
import { buildCoursePage } from '../course-model/course-page'
import { answersByDay, habitOf } from './practice/habit'
import { PracticeService, WARM_WITHIN_DAYS } from './practice/practice-service'
import type { PracticeWriterFn, WrittenGraderFn } from './practice/question-writer'
import { courseActivityTitles, courseDataItems, studyCourseNames } from './study-courses'
import type { OutsideSourceService } from './outside/outside-service'
import { StudyTimelineStore } from './study-timeline-store'

export interface StudyServiceDeps {
  /** The app's data folder. */
  baseDir: string
  /** The Course Model: the courses the app read and saved, and what is known of them. */
  model: CourseModel
  /**
   * The model that writes a course's concepts, when the student has set one up (a key). Asked once per
   * source, in the background after the rule-based pass and only for a course the student opened, so Study
   * never waits on it (portal/course-model/model-distiller.ts); the distiller itself refuses while a run is going.
   * Absent: the rule-based concepts stay.
   */
  distiller?: () => ModelDistillerFn | undefined
  /** The model that writes practice questions, and the one that grades a written answer, when the student has a key. */
  practiceWriter?: () => PracticeWriterFn | undefined
  practiceGrader?: () => WrittenGraderFn | undefined
  /** Looks up free outside sources for thin concepts on the open web; tests and the eval pass none, so they make no network call. */
  outside?: OutsideSourceService
  /** The checklist's items as they are now. */
  checklist: () => readonly ExamChecklistItem[]
  /** The folder a course's cheat sheets are written to. */
  sheetsDir: (course: string) => string
  now?: () => number
  /** The PDF printer (tests pass their own or none). */
  renderPdf?: (html: string) => Promise<Buffer | null>
}

export const STUDY_DAILY_MINUTES_MIN = 15
export const STUDY_DAILY_MINUTES_MAX = 240
/** A course's saved material is looked through again for new sources after this long. */
const BRAIN_REFRESH_MS = 10 * 60 * 1000

/** Answers from the weakest to the strongest. */
const RECALL_ORDER: readonly StudyRecall[] = ['again', 'hard', 'good', 'easy']

const sameCourse = (a: string, b: string): boolean => a.trim().toLowerCase().replace(/\s+/g, ' ') === b.trim().toLowerCase().replace(/\s+/g, ' ')

const citeOf = (c: KnowledgeCitation): string => `${c.sourceTitle}${c.page ? `, p. ${c.page}` : ''}`

export class StudyService {
  private readonly timeline: StudyTimelineStore
  private readonly profiles: LearnerProfileStore
  private readonly knowledge: ConceptStore
  private readonly practiceSvc: PracticeService
  /** Per exam: when its practice was last written ahead (not asked again for a while, so a refused model is not hammered). */
  private readonly warmedAt = new Map<string, number>()
  /** Per course: when its saved material was last looked through, and which read of the course that was. */
  private readonly brainReadAt = new Map<string, { at: number; treeReadAt: number }>()
  /** Per course: the look through its saved material that is under way (two askers share it). */
  private readonly brainReading = new Map<string, Promise<void>>()
  /** Changes to the timeline, one after the other (two at once would each save over the other). */
  private timelineQueue: Promise<unknown> = Promise.resolve()

  constructor(private readonly deps: StudyServiceDeps) {
    this.timeline = new StudyTimelineStore(deps.baseDir)
    this.profiles = new LearnerProfileStore(deps.baseDir)
    this.knowledge = deps.model.concepts
    this.practiceSvc = new PracticeService({ baseDir: deps.baseDir, model: deps.model, outside: deps.outside, writer: deps.practiceWriter, grader: deps.practiceGrader, now: deps.now })
  }

  private now(): number {
    return this.deps.now ? this.deps.now() : Date.now()
  }

  // ── exams and plans ─────────────────────────────────────────────────────────────────────────

  /** The syllabus of each course the app has read, by course name ('' courses left out). */
  private syllabi(courses: readonly string[]): Record<string, string> {
    const out: Record<string, string> = {}
    for (const course of courses) {
      const tree = this.deps.model.tree.loadTree(course)
      if (!tree) continue
      const found = tree.nodes.filter((n) => (n.kind === 'file' || n.kind === 'other') && !n.hidden && (SYLLABUS_TITLE_RE.test(n.title) || SYLLABUS_TITLE_RE.test(n.fileName || '')))
      for (const node of found) {
        const text = this.deps.model.tree.loadItem(course, node.id)?.doc.text
        if (text && text.trim()) {
          out[course] = text
          break
        }
      }
    }
    return out
  }

  private topicsOf = (exam: Pick<StudyExam, 'course'>): StudyTopic[] => {
    const index = this.knowledge.load(exam.course)
    return index ? topicsOfCourse(index) : []
  }

  /**
   * The timeline brought up to date with the checklist and saved (study-planner.ts `syncTimeline`).
   * The courses in it are distilled first from what was saved for them, so a plan names the
   * course's own topics the first time it is shown.
   */
  private sync(change?: (t: StudyTimeline) => StudyTimeline): Promise<StudyTimeline> {
    const run = this.timelineQueue.then(() => this.syncNow(change))
    this.timelineQueue = run.catch(() => undefined)
    return run
  }

  private async syncNow(change?: (t: StudyTimeline) => StudyTimeline): Promise<StudyTimeline> {
    const now = this.now()
    const items = this.deps.checklist()
    const before = this.timeline.load(now)
    const changed = change ? change(before) : before
    // Every course the app read counts, not only the last sweep's (study-courses.ts)
    const trees = this.deps.model.tree.listTrees()
    const courseItems = courseDataItems(trees, items, now)
    const courses = studyCourseNames([items.map((i) => i.course), courseItems.map((i) => i.course), changed.exams.map((e) => e.course), changed.manual.map((e) => e.course), trees.map((t) => t.courseName)])
    for (const course of courses) await this.brain(course, false)
    const next = syncTimeline(changed, { items, courseItems, activities: courseActivityTitles(trees), syllabi: this.syllabi(courses), topicsOf: this.topicsOf, nowMs: now })
    this.timeline.save(next)
    // An exam is linked to the concepts it covers once the course has any (Automate's tasks are linked as the course is read)
    for (const e of next.exams) {
      const key = `exam:${e.id}`
      if (this.deps.model.knows(e.course) && !this.deps.model.linkFor(e.course, key)) this.deps.model.linkTask(e.course, { key, title: e.title, kind: 'exam' })
    }
    return next
  }

  private blockView(plan: StudyPlan, b: StudyBlock): StudyBlockView {
    const titleOf = new Map(plan.topics.map((t) => [t.id, t.title]))
    return { id: b.id, day: b.day, kind: b.kind, minutes: b.minutes, topicIds: b.topicIds, topics: b.topicIds.map((id) => titleOf.get(id) || id), done: Boolean(b.done), ...(b.movedFrom ? { movedFrom: b.movedFrom } : {}) }
  }

  private view(t: StudyTimeline, error?: string): StudyOverview {
    const today = dayOf(this.now())
    const exams: StudyExamView[] = t.exams.map((e) => {
      const plan = t.plans.find((p) => p.examId === e.id)
      const progress = plan ? planProgress(plan) : null
      return {
        id: e.id,
        course: e.course,
        title: e.title,
        at: e.at,
        kind: e.kind,
        source: e.source,
        ...(e.itemId ? { itemId: e.itemId } : {}),
        ...(e.weight !== undefined ? { weight: e.weight } : {}),
        ...(e.weightFrom ? { weightFrom: e.weightFrom } : {}),
        daysLeft: Math.max(0, daysBetween(today, e.at.slice(0, 10)).length - 1),
        plan: plan && progress ? { short: plan.short, doneMinutes: progress.done, totalMinutes: progress.total, blocks: plan.blocks.map((b) => this.blockView(plan, b)) } : null
      }
    })
    const agenda = agendaFor(t, today).map(({ plan, block }) => ({ examId: plan.examId, examTitle: plan.title, course: plan.course, block: this.blockView(plan, block) }))
    const courses = studyCourseNames([this.deps.checklist().map((i) => i.course), t.exams.map((e) => e.course), this.deps.model.tree.listTrees().map((tree) => tree.courseName)])
    // A day is due when any exam's plan puts a block on it; a day with none pauses the streak
    const dueDays = new Set(exams.flatMap((e) => e.plan?.blocks.map((b) => b.day) ?? []))
    const habit = habitOf({ answers: answersByDay(this.practiceSvc.answerTimes(courses)), today, dueOn: (d) => dueDays.has(d), goalMinutes: t.dailyMinutes })
    return { today, habit, dailyMinutes: t.dailyMinutes, exams, agenda, courses, ...(error ? { error } : {}) }
  }

  async overview(): Promise<StudyOverview> {
    const timeline = await this.sync()
    this.warmPractice(timeline)
    return this.view(timeline)
  }

  /** The practice of exams within `WARM_WITHIN_DAYS` is written in the background, at most once in half an hour per exam. */
  private warmPractice(t: StudyTimeline): void {
    const now = this.now()
    const today = dayOf(now)
    for (const e of t.exams) {
      const away = daysBetween(today, e.at.slice(0, 10)).length - 1
      if (away < 0 || away > WARM_WITHIN_DAYS || now - (this.warmedAt.get(e.id) ?? 0) < 30 * 60 * 1000) continue
      this.warmedAt.set(e.id, now)
      const index = this.knowledge.load(e.course)
      if (index) this.practiceSvc.warm(e.course, [{ id: e.id, title: e.title, unitKeys: this.examTopics(index, e.id, false) }])
    }
  }

  /** An exam the student adds by hand; one of the same course and title replaces a found one. */
  async addExam(input: StudyExamInput): Promise<StudyOverview> {
    const pct = typeof input.weightPercent === 'number' && input.weightPercent > 0 && input.weightPercent <= 100 ? input.weightPercent / 100 : undefined
    const exam = manualExam({ course: input.course, title: input.title, at: input.at, ...(pct !== undefined ? { weight: pct } : {}) }, this.now())
    if (!exam || !exam.course) return this.view(await this.sync(), 'An exam needs a course, a name and a date that is still ahead.')
    return this.view(await this.sync((t) => ({ ...t, manual: [...t.manual.filter((e) => e.id !== exam.id), exam], dismissed: t.dismissed.filter((id) => id !== exam.id) })))
  }

  /** "This is not an exam": one the student added is removed, a found one is not shown again. */
  async dismissExam(examId: string): Promise<StudyOverview> {
    return this.view(
      await this.sync((t) => ({
        ...t,
        manual: t.manual.filter((e) => e.id !== examId),
        exams: t.exams.filter((e) => e.id !== examId),
        // Only an exam the app found is remembered as "not an exam" (each part of a sitting); an id it never showed is nothing
        dismissed: [...new Set([...t.dismissed, ...t.exams.filter((e) => e.id === examId && e.source !== 'manual').flatMap((e) => e.parts ?? [e.id])])]
      }))
    )
  }

  /** Minutes a day; plans nothing was done in yet are made again with it, begun ones use it from now on. */
  async setDailyMinutes(minutes: number): Promise<StudyOverview> {
    const daily = Math.min(STUDY_DAILY_MINUTES_MAX, Math.max(STUDY_DAILY_MINUTES_MIN, Math.round((Number.isFinite(minutes) ? minutes : 60) / 5) * 5))
    return this.view(
      await this.sync((t) => ({
        ...t,
        dailyMinutes: daily,
        plans: t.plans.filter((p) => p.blocks.some((b) => b.done)).map((p) => ({ ...p, dailyMinutes: daily, maxDailyMinutes: Math.max(daily, p.maxDailyMinutes) }))
      }))
    )
  }

  async markBlock(examId: string, blockId: string, done: boolean): Promise<StudyOverview> {
    return this.view(await this.sync((t) => ({ ...t, plans: t.plans.map((p) => (p.examId === examId ? markBlock(p, blockId, done) : p)) })))
  }

  // ── the course ──────────────────────────────────────────────────────────────────────────────

  /**
   * The course's knowledge, distilled from the material the app already saved for it (nothing is
   * read from the portal here). null when the app has not read the course and the student has
   * written no note for it.
   */
  private async brain(course: string, opened = true): Promise<CourseKnowledgeIndex | null> {
    const key = course.trim().toLowerCase()
    const reading = this.brainReading.get(key)
    if (reading) await reading
    else {
      // A course the app never read has nothing saved: no empty file is made for it
      const treeReadAt = this.deps.model.tree.loadTree(course)?.readAt ?? 0
      const last = this.brainReadAt.get(key)
      const now = this.now()
      // Looked through again when the course was read again, and now and then for sources read since
      if (treeReadAt > 0 && (!last || last.treeReadAt !== treeReadAt || now - last.at > BRAIN_REFRESH_MS || now < last.at)) {
        const work = this.deps.model
          .refresh(course)
          .then(
            () => undefined,
            () => undefined // what was distilled before is still there
          )
          .finally(() => {
            this.brainReadAt.set(key, { at: this.now(), treeReadAt })
            this.brainReading.delete(key)
          })
        this.brainReading.set(key, work)
        await work
      }
    }
    // Only a course the student opened is written by the model, and only between runs (the distiller refuses during one)
    if (opened) this.distillInBackground(course)
    return this.knowledge.load(course)
  }

  /** The model writes the course's concepts once per source, after the rules have given the student something to study. */
  private distillInBackground(course: string): void {
    const distiller = this.deps.distiller?.()
    if (!distiller || !this.deps.model.tree.loadTree(course)) return
    this.deps.model.refresh(course, { modelDistiller: distiller }).catch(() => undefined)
  }

  private courseView(course: string, index: CourseKnowledgeIndex | null): StudyCourseView {
    const now = this.now()
    const profile = courseProfileOf(this.profiles.load(now), course)
    const topics = index ? topicsOfCourse(index) : []
    const titleOf = new Map(topics.map((t) => [t.id, t.title]))
    const ids = topics.map((t) => t.id)
    return {
      course: index?.courseName || course,
      courseType: courseTypeOf(index?.entries ?? []).type,
      ready: topics.length > 0,
      sourcesRead: index ? Object.keys(index.sources).length : 0,
      topics: studyQueue(ids, profile.mastery, now).map((q) => ({ id: q.topicId, title: titleOf.get(q.topicId) || q.topicId, level: q.level, why: q.why, entries: index ? entriesOfTopic(index, q.topicId).length : 0 })),
      summary: masterySummary(ids, profile.mastery, now),
      notes: (index?.studentNotes ?? []).map((n) => {
        const topicId = noteTopicId(topics, n)
        return { id: n.id, title: n.title, body: n.body, topicId, topicTitle: topicId === WHOLE_COURSE_TOPIC ? '' : titleOf.get(topicId) || n.unitTitle || '', useInAssignments: n.pinnedToAutomation }
      }),
      sessionMinutes: Math.min(MAX_SESSION_MINUTES, Math.max(MIN_SESSION_MINUTES, profile.prefs.sessionMinutes)),
      simpler: profile.prefs.simpler
    }
  }

  async course(course: string): Promise<StudyCourseView> {
    return this.courseView(course, await this.brain(course))
  }

  /**
   * The topics an exam's sitting is about: today's blocks when there are any left, else the whole
   * plan. Only topics the course has: a plan made before the course was read has the exam itself
   * as its one topic, which narrows nothing.
   */
  private examTopics(index: CourseKnowledgeIndex, examId: string | undefined, onlyToday: boolean): string[] {
    if (!examId) return []
    const now = this.now()
    const plan = this.timeline.load(now).plans.find((p) => p.examId === examId && sameCourse(p.course, index.courseName))
    if (!plan) return []
    const known = new Set(topicsOfCourse(index).map((t) => t.id))
    const today = onlyToday ? plan.blocks.filter((b) => b.day === dayOf(now) && !b.done).flatMap((b) => b.topicIds).filter((id) => known.has(id)) : []
    return [...new Set(today.length > 0 ? today : plan.topics.map((t) => t.id).filter((id) => known.has(id)))]
  }

  async session(input: { course: string; examId?: string; minutes?: number }): Promise<StudySessionView> {
    const now = this.now()
    const index = (await this.brain(input.course)) ?? this.knowledge.loadOrCreate(input.course)
    const profile = courseProfileOf(this.profiles.load(now), input.course)
    const s = buildStudySession({ index, profile, nowMs: now, topicIds: this.examTopics(index, input.examId, true), ...(input.minutes ? { minutes: input.minutes } : {}) })
    const titleOf = new Map(s.topics.map((t) => [t.topicId, t.title]))
    const starred = new Set(index.entries.filter((e) => e.starred).map((e) => e.id))
    const cards: StudyCardView[] = s.cards.map((c) => ({
      id: c.id,
      topicId: c.topicId,
      topicTitle: titleOf.get(c.topicId) || '',
      format: c.format,
      front: c.front,
      ...(c.body ? { body: c.body } : {}),
      ...(c.back ? { back: c.back } : {}),
      ...(c.sides ? { sides: c.sides } : {}),
      sources: [...new Set(c.citations.map(citeOf))],
      minutes: c.minutes,
      entryId: c.entryIds[0] || '',
      starred: starred.has(c.entryIds[0] || '')
    }))
    return { course: s.course, courseType: s.courseType, depth: s.depth, minutes: s.minutes, plannedMinutes: s.plannedMinutes, topics: s.topics, cards }
  }

  /**
   * How one topic went in one sitting. Several cards of a topic are one look at it, not several:
   * they count as one answer, the weakest of them (a topic is not solid after one sitting because
   * it had three cards), and the topic's next look moves once.
   */
  answer(input: { course: string; topicId: string; recalls: readonly StudyRecall[] }): StudyCourseView {
    const now = this.now()
    const weakest = RECALL_ORDER.find((r) => input.recalls.includes(r))
    if (input.topicId && weakest) this.profiles.save(recordAnswer(this.profiles.load(now), input.course, input.topicId, weakest, now))
    return this.courseView(input.course, this.knowledge.load(input.course))
  }

  /** Simpler / Example / Quiz me / shorter / longer, kept for the course. */
  adapt(input: { course: string; adaptation: StudyAdaptation }): StudyCourseView {
    const now = this.now()
    this.profiles.save(adaptCourse(this.profiles.load(now), input.course, input.adaptation, now))
    return this.courseView(input.course, this.knowledge.load(input.course))
  }

  // ── the guide and the cheat sheet ───────────────────────────────────────────────────────────

  private sheetFor(index: CourseKnowledgeIndex, input: { course: string; examId?: string }, maxChars?: number): CheatSheet {
    const now = this.now()
    const exam = input.examId ? this.timeline.load(now).exams.find((e) => e.id === input.examId && sameCourse(e.course, index.courseName)) : undefined
    return buildCheatSheet({
      index,
      profile: courseProfileOf(this.profiles.load(now), input.course),
      nowMs: now,
      ...(exam ? { title: `${exam.course} — ${exam.title}: cheat sheet` } : {}),
      topicIds: this.examTopics(index, exam?.id, false),
      ...(maxChars ? { maxChars } : {})
    })
  }

  async guide(input: { course: string; examId?: string }): Promise<StudyGuideView> {
    const index = (await this.brain(input.course)) ?? this.knowledge.loadOrCreate(input.course)
    const sheet = this.sheetFor(index, input)
    return {
      course: sheet.course,
      title: sheet.title,
      sections: sheet.sections.map((s) => ({ topicId: s.topicId, heading: s.heading, level: s.level, lines: s.lines.map((l) => ({ label: l.label, text: l.text, note: l.kind === 'note', tag: sourceTagOf(l) })) })),
      sources: sheet.sources,
      leftOut: sheet.leftOut
    }
  }

  /** The cheat sheet as a one-page PDF and a Word file in the course's Study folder. */
  async exportSheet(input: { course: string; examId?: string }): Promise<StudySheetFiles> {
    const index = (await this.brain(input.course)) ?? this.knowledge.loadOrCreate(input.course)
    const first = this.sheetFor(index, input)
    if (first.sections.length === 0) return { ok: false, error: 'There is nothing to put on a cheat sheet for this course yet.' }
    const files = await exportCheatSheet({ build: (maxChars) => this.sheetFor(index, input, maxChars), dir: this.deps.sheetsDir(index.courseName || input.course), name: first.title, ...(this.deps.renderPdf ? { renderPdf: this.deps.renderPdf } : {}) })
    if (!files.pdfPath && !files.docxPath) return { ok: false, error: 'The cheat sheet could not be saved.' }
    return { ok: true, ...(files.pdfPath ? { pdfPath: files.pdfPath } : {}), ...(files.docxPath ? { docxPath: files.docxPath } : {}), ...(files.pages ? { pages: files.pages } : {}) }
  }

  // ── practice ────────────────────────────────────────────────────────────────────────────────

  async practice(course: string): Promise<StudyPracticeCourseView> {
    const view = await this.practiceSvc.practice(course)
    const index = this.knowledge.load(course)
    if (!index) return view
    const examUnits: Record<string, string[]> = {}
    for (const e of this.timeline.load(this.now()).exams) if (sameCourse(e.course, course)) examUnits[e.id] = this.examTopics(index, e.id, false)
    return { ...view, examUnits }
  }

  /** A practice quiz for an upcoming test (its units and concepts), or for the course when no test is named. */
  async practiceQuiz(input: { course: string; examId?: string; unitId?: string; size?: number }): Promise<StudyPracticeQuizView> {
    const index = this.knowledge.load(input.course)
    const exam = input.examId ? this.timeline.load(this.now()).exams.find((e) => e.id === input.examId && sameCourse(e.course, input.course)) : undefined
    return this.practiceSvc.quiz({
      course: input.course,
      ...(input.unitId ? { unitId: input.unitId } : {}),
      ...(exam && index ? { exam: { id: exam.id, title: exam.title, unitKeys: this.examTopics(index, exam.id, false) } } : {}),
      ...(input.size ? { size: input.size } : {})
    })
  }

  practiceAnswer(input: StudyAnswerInput): Promise<StudyAnswerResult> {
    return this.practiceSvc.answer(input)
  }

  // ── the course page ─────────────────────────────────────────────────────────────────────────

  /** The course as Courses shows it: units by week, the next test, the AI rule and the grades. Read from what is saved. */
  async coursePage(course: string): Promise<CoursePageView> {
    const index = await this.brain(course)
    const name = index?.courseName || this.deps.model.tree.loadTree(course)?.courseName || course
    const now = this.now()
    const exam = this.timeline.load(now).exams.filter((e) => sameCourse(e.course, name)).sort((a, b) => a.at.localeCompare(b.at))[0]
    const topics = index ? topicsOfCourse(index) : []
    const titleOf = new Map(topics.map((t) => [t.id, t.title]))
    const standing = this.practiceSvc.standing(name)
    const tree = this.deps.model.tree.loadTree(name)
    return buildCoursePage({
      course: name,
      tree,
      readNodeIds: tree ? this.deps.model.tree.savedItemIds(name, tree.nodes) : new Set(),
      index,
      levelOf: standing.levelOf,
      fedResultKeys: standing.fedResultKeys,
      topicOf: topicIdOf,
      nextTest: exam && index ? { examId: exam.id, title: exam.title, at: exam.at, daysLeft: Math.max(0, daysBetween(dayOf(now), exam.at.slice(0, 10)).length - 1), topicIds: this.examTopics(index, exam.id, false) } : null,
      ruleSources: this.ruleSources(name),
      topicTitle: (id) => titleOf.get(id) || ''
    })
  }

  /** The texts that may state the course's AI rule: the syllabus first, then the other saved pages. */
  private ruleSources(course: string): Array<{ title: string; text: string }> {
    const tree = this.deps.model.tree.loadTree(course)
    const syllabi = (tree?.nodes ?? [])
      .filter((n) => !n.hidden && (SYLLABUS_TITLE_RE.test(n.title) || SYLLABUS_TITLE_RE.test(n.fileName || '')))
      .flatMap((n) => {
        const text = this.deps.model.tree.loadItem(course, n.id)?.doc.text
        return text ? [{ title: n.title, text }] : []
      })
    const saved = this.deps.model.sources.listForCourse(course).map((s) => ({ title: s.title, text: s.excerpt, syllabus: s.sourceKind === 'syllabus' }))
    return [...syllabi, ...saved.filter((s) => s.syllabus), ...saved.filter((s) => !s.syllabus)].map(({ title, text }) => ({ title, text }))
  }

  // ── the student's notes ─────────────────────────────────────────────────────────────────────

  /** A note of the student's; kept for assignments it travels with them (portal/study/study-grounding.ts). */
  saveNote(input: StudyNoteInput): StudyCourseView {
    const title = (input.title || '').trim()
    const body = (input.body || '').trim()
    const index = this.knowledge.load(input.course)
    if (body) {
      const topic = input.topicId && input.topicId !== WHOLE_COURSE_TOPIC && index ? topicsOfCourse(index).find((t) => t.id === input.topicId) : undefined
      this.knowledge.upsertStudentNote(input.course, {
        ...(input.id ? { id: input.id } : {}),
        title: title || body.slice(0, 40),
        body,
        // A topic made from a unit's name alone has no id of the course's own
        ...(topic ? { ...(topic.id.startsWith('unit:') ? {} : { unitId: topic.id }), unitTitle: topic.title } : {}),
        pinnedToAutomation: input.useInAssignments !== false
      })
    }
    return this.courseView(input.course, this.knowledge.load(input.course))
  }

  deleteNote(input: { course: string; id: string }): StudyCourseView {
    this.knowledge.deleteStudentNote(input.course, input.id)
    return this.courseView(input.course, this.knowledge.load(input.course))
  }

  /** A starred thing of the course goes with its assignments, as a kept note does. */
  star(input: { course: string; entryId: string; starred: boolean }): { starred: boolean } {
    const entry = input.entryId ? this.knowledge.toggleStar(input.course, input.entryId, Boolean(input.starred)) : null
    return { starred: Boolean(entry?.starred) }
  }
}
