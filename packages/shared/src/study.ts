/**
 * Study tab contract (PLAN.md S5): what the Study side of the app shows and what the student can
 * do there. Plain data only, so it crosses the bridge as it is. The work behind it is in the
 * desktop app (`electron/services/autofill/portal/study/`).
 */

export const STUDY_CHANNELS = {
  OVERVIEW: 'study:overview',
  ADD_EXAM: 'study:add-exam',
  DISMISS_EXAM: 'study:dismiss-exam',
  SET_DAILY_MINUTES: 'study:set-daily-minutes',
  MARK_BLOCK: 'study:mark-block',
  COURSE: 'study:course',
  SESSION: 'study:session',
  ANSWER: 'study:answer',
  ADAPT: 'study:adapt',
  GUIDE: 'study:guide',
  EXPORT_SHEET: 'study:export-sheet',
  SAVE_NOTE: 'study:save-note',
  DELETE_NOTE: 'study:delete-note',
  STAR: 'study:star',
  PRACTICE: 'study:practice',
  PRACTICE_QUIZ: 'study:practice-quiz',
  PRACTICE_ANSWER: 'study:practice-answer',
  COURSE_PAGE: 'study:course-page'
} as const

export type StudyMasteryLevel = 'unseen' | 'shaky' | 'solid'
/** How an answer went: not known, known with effort, known, known at once. */
export type StudyRecall = 'again' | 'hard' | 'good' | 'easy'
/** What the student can ask for in one click during a session. */
export type StudyAdaptation = 'simpler' | 'example' | 'quiz-me' | 'shorter' | 'longer' | 'reset'
export type StudyCourseType = 'quant' | 'seminar' | 'memorization' | 'mixed'
export type StudyCardFormat = 'explain' | 'worked-example' | 'practice-problem' | 'flashcard' | 'compare-arguments' | 'quiz'
export type StudyBlockKind = 'learn' | 'review' | 'final-review'
/** Why a topic stands where it does in the order of study. */
export type StudyTopicWhy = 'forgetting' | 'new' | 'due' | 'keep-fresh'

export interface StudyBlockView {
  id: string
  /** "YYYY-MM-DD", the computer's own day. */
  day: string
  kind: StudyBlockKind
  minutes: number
  topicIds: string[]
  topics: string[]
  done: boolean
  /** The day it was first planned for, when a missed day moved it. */
  movedFrom?: string
}

export interface StudyPlanView {
  /** The days left do not hold everything that was wanted. */
  short: boolean
  doneMinutes: number
  totalMinutes: number
  blocks: StudyBlockView[]
}

export interface StudyExamView {
  id: string
  course: string
  title: string
  /** Local date and time, "YYYY-MM-DDTHH:MM". */
  at: string
  kind: 'exam' | 'quiz'
  /**
   * Where it was found: the checklist, the course's own data (a course the app read that the
   * checklist does not cover), the syllabus, or added by the student.
   */
  source: 'checklist' | 'course' | 'syllabus' | 'manual'
  /**
   * The checklist task it was found as (`PortalMissionItem.id`, this sweep's), when it came from
   * the checklist. For one sitting of several, the lead part's task; the others match by title.
   */
  itemId?: string
  /** Share of the course grade (0 to 1) when the syllabus gives it, and the row it came from. */
  weight?: number
  weightFrom?: string
  /** Whole days until the exam's day (0: today). */
  daysLeft: number
  plan: StudyPlanView | null
}

/** The student's practice habit: a streak of practice days, kept apart from the daily goal. */
export interface StudyHabitView {
  /** Days in a row with any practice; a day nothing was due neither adds to it nor breaks it. */
  streakDays: number
  practicedToday: boolean
  /** Nothing is due today, so a day without practice would not break the streak. */
  paused: boolean
  /** Minutes of practice today, estimated from the answers given. */
  minutesToday: number
  /** The daily goal in minutes (the plan's `dailyMinutes`). */
  goalMinutes: number
}

export interface StudyOverview {
  /** Today, "YYYY-MM-DD". */
  today: string
  /** Absent when the service has no practice record yet. */
  habit?: StudyHabitView
  /** Minutes a day the student means to study, all exams together. */
  dailyMinutes: number
  /** Soonest first. */
  exams: StudyExamView[]
  /** What to study today, across every exam. */
  agenda: Array<{ examId: string; examTitle: string; course: string; block: StudyBlockView }>
  /** Courses the checklist knows (for adding an exam by hand). */
  courses: string[]
  /** Why the last change was not made, in plain words. */
  error?: string
}

export interface StudyExamInput {
  course: string
  title: string
  /** "YYYY-MM-DDTHH:MM". */
  at: string
  /** Share of the grade in percent, when the student knows it. */
  weightPercent?: number
}

export interface StudyTopicView {
  id: string
  title: string
  level: StudyMasteryLevel
  why: StudyTopicWhy
  /** Things the app knows about it from the course's material. */
  entries: number
}

export interface StudyNoteView {
  id: string
  title: string
  body: string
  topicId: string
  topicTitle: string
  /** Sent with this course's assignments in Automate. */
  useInAssignments: boolean
}

export interface StudyCourseView {
  course: string
  courseType: StudyCourseType
  /** The course's material has been read and there is something to study from. */
  ready: boolean
  /** Sources of the course the knowledge comes from. */
  sourcesRead: number
  /** In the order to study them. */
  topics: StudyTopicView[]
  summary: Record<StudyMasteryLevel, number>
  notes: StudyNoteView[]
  sessionMinutes: number
  simpler: boolean
}

export interface StudyCardView {
  id: string
  topicId: string
  topicTitle: string
  format: StudyCardFormat
  front: string
  body?: string
  back?: string
  sides?: Array<{ title: string; text: string }>
  /** Where the words come from: "Week 3 slides, p. 4". Never empty. */
  sources: string[]
  minutes: number
  /** The thing of the course the card is made from, and whether the student starred it. */
  entryId: string
  starred: boolean
}

export interface StudySessionView {
  course: string
  courseType: StudyCourseType
  depth: 'plain' | 'standard'
  minutes: number
  plannedMinutes: number
  topics: Array<{ topicId: string; title: string; level: StudyMasteryLevel; why: StudyTopicWhy }>
  cards: StudyCardView[]
}

export interface StudyGuideView {
  course: string
  title: string
  /** Weakest topic first. */
  sections: Array<{
    topicId: string
    heading: string
    level: StudyMasteryLevel
    lines: Array<{ label: string; text: string; note: boolean; tag: string }>
  }>
  sources: string[]
  /** Lines a longer sheet would also hold. */
  leftOut: number
}

export interface StudySheetFiles {
  ok: boolean
  pdfPath?: string
  docxPath?: string
  pages?: number
  error?: string
}

export interface StudyNoteInput {
  course: string
  id?: string
  title: string
  body: string
  /** The topic it belongs to; absent or "*": the whole course. */
  topicId?: string
  useInAssignments: boolean
}

export type StudyPracticeFormat = 'multiple-choice' | 'true-false' | 'numeric' | 'short-answer' | 'recall'

/** One practice question as the student sees it before answering: no answer, no quote. */
export interface StudyQuestionView {
  id: string
  unitTitle: string
  conceptTitle: string
  format: StudyPracticeFormat
  stem: string
  choices?: string[]
  /** `rules`: a card made straight from the course pages, not a question the model wrote. */
  madeBy: 'model' | 'rules'
  why: 'forgotten' | 'new' | 'due' | 'refresh'
}

export interface StudyConceptMasteryView {
  conceptId: string
  title: string
  unitTitle: string
  level: StudyMasteryLevel
  /** 0 to 1: the chance it is remembered now. */
  retrievability: number
}

export interface StudyPracticeUnitView {
  unitId: string
  title: string
  questions: number
  /** Questions of this unit that came from the model and passed every check. */
  checked: number
  /** Questions the model wrote that were dropped because their quote was not in the course pages. */
  droppedNoAnchor: number
  droppedOther: number
  /** Why the student sees rule-made cards here, in plain words; absent when the questions stand alone. */
  note?: string
}

/** A grade the school gave, read back: the work counted in mastery. */
export interface StudyGradeView {
  title: string
  earned: number
  possible: number
  /** ISO 8601. */
  gradedAt: string
}

/** A free resource from outside the course, always shown labelled as outside. */
export interface StudyOutsideSource {
  title: string
  url: string
  /** One line: why this helps with the concept. */
  about: string
  /** The thinly covered concept of the course it is for. */
  concept: string
  /** Where it comes from, in the student's words ("Wikipedia", "OpenStax"). */
  from: string
}

export interface StudyPracticeCourseView {
  course: string
  /** Practice answers given in this course, ever. */
  answered: number
  /** Cards due for review now. */
  dueNow: number
  /** ISO 8601: when the next card falls due after now; absent when nothing is scheduled. */
  nextReviewAt?: string
  /** Grades read back from the school, newest first. */
  grades: StudyGradeView[]
  /** Open resources outside the course's own material. */
  outside: StudyOutsideSource[]
  /** A look-up of outside sources is under way; the page asks again until it ends. */
  outsideLooking?: boolean
  /** Per upcoming test: the unit ids its plan covers (the readiness of a test counts these units only). */
  examUnits?: Record<string, string[]>
  concepts: StudyConceptMasteryView[]
  units: StudyPracticeUnitView[]
  /** What the student's later recall says about the formats, once there is enough of it. */
  formats: Array<{ format: StudyPracticeFormat; recalls: number; weight: number }>
}

export interface StudyPracticeQuizView {
  course: string
  examId?: string
  title: string
  questions: StudyQuestionView[]
  /** Notes the units gave (few checked questions, no model yet). */
  notes: string[]
}

export interface StudyAnswerInput {
  course: string
  itemId: string
  /** The choice, true/false, number or written answer. */
  response: string
  /** For a written answer the model cannot grade: how it went, said by the student. */
  selfRating?: StudyRecall
}

export interface StudyAnswerResult {
  /** null: a written answer waiting for the student's own rating. */
  correct: boolean | null
  needsSelfRating: boolean
  answer: string
  explanation: string
  /** What the course says, with the words quoted from it. */
  cite: { sourceTitle: string; page?: number; quote: string }
  feedback?: string
  concept?: StudyConceptMasteryView
  /** After a miss: one more question on the same concept. */
  followUp?: StudyQuestionView
}

export interface StudyBridgeApi {
  overview: () => Promise<StudyOverview>
  addExam: (input: StudyExamInput) => Promise<StudyOverview>
  dismissExam: (examId: string) => Promise<StudyOverview>
  setDailyMinutes: (minutes: number) => Promise<StudyOverview>
  markBlock: (examId: string, blockId: string, done: boolean) => Promise<StudyOverview>
  course: (course: string) => Promise<StudyCourseView>
  session: (input: { course: string; examId?: string; minutes?: number }) => Promise<StudySessionView>
  /** How the cards of one topic went in one sitting: counted as one answer, the weakest of them. */
  answer: (input: { course: string; topicId: string; recalls: StudyRecall[] }) => Promise<StudyCourseView>
  adapt: (input: { course: string; adaptation: StudyAdaptation }) => Promise<StudyCourseView>
  guide: (input: { course: string; examId?: string }) => Promise<StudyGuideView>
  exportSheet: (input: { course: string; examId?: string }) => Promise<StudySheetFiles>
  saveNote: (input: StudyNoteInput) => Promise<StudyCourseView>
  deleteNote: (input: { course: string; id: string }) => Promise<StudyCourseView>
  /** A starred thing travels with this course's assignments in Automate, like a kept note. */
  star: (input: { course: string; entryId: string; starred: boolean }) => Promise<{ starred: boolean }>
  practice: (input: { course: string }) => Promise<StudyPracticeCourseView>
  /** A practice quiz for an upcoming test (its concepts, in its format), for one unit, or for the course when neither is named. */
  practiceQuiz: (input: { course: string; examId?: string; unitId?: string; size?: number }) => Promise<StudyPracticeQuizView>
  practiceAnswer: (input: StudyAnswerInput) => Promise<StudyAnswerResult>
  /** A course's page in Courses, read from what the app already saved (read only: nothing reaches the portal). */
  coursePage: (course: string) => Promise<CoursePageView>
}

// ── the course page (Courses: Overview and Grades and feedback) ─────────────────────────────────

/** A file of a unit, as the portal lists it. `read` is true once the app has read its text. */
export interface CoursePageFile {
  id: string
  title: string
  url?: string
  read: boolean
}

/** Work in a unit: an assignment, quiz or discussion, with its grade once graded. */
export interface CoursePageWork {
  key: string
  title: string
  kind: 'assignment' | 'quiz' | 'discussion'
  dueAt?: string
  /** `earned / possible`, once the portal graded it. */
  score?: { earned: number; possible: number }
}

export interface CoursePageUnit {
  id: string
  title: string
  files: CoursePageFile[]
  work: CoursePageWork[]
  /** How many things the course says in this unit that Study can practise. */
  concepts: number
  mastery: Record<StudyMasteryLevel, number>
  /** 0 to 1, from mastery: a solid concept counts one, a shaky one half, an unseen one nothing. */
  progress: number
}

export interface CoursePageNextTest {
  examId: string
  title: string
  at: string
  daysLeft: number
  /** 0 to 1, the same measure as a unit's progress over the test's units; null when nothing to practise is known. */
  readiness: number | null
  /** Names of the units the test covers. */
  units: string[]
}

/** What the course says about using AI, and where the app found it. */
export interface CoursePageRule {
  text: string
  foundIn: string
  page?: number
}

/** One graded item. `feedback` is the instructor's comment as the portal gave it; `fedPractice` is true once the grade moved mastery. */
export interface CoursePageGrade {
  key: string
  title: string
  earned: number
  possible: number
  gradedAt: string
  feedback?: string
  fedPractice: boolean
}

export interface CoursePageView {
  course: string
  /** "ECON 210" when the course's name starts with a code, else empty. */
  code: string
  name: string
  /** The school site the course was read from (host name), when known. */
  portal: string
  /** Files and pages of the course the app has read. */
  filesRead: number
  /** False until the course's material has been read. */
  ready: boolean
  units: CoursePageUnit[]
  nextTest: CoursePageNextTest | null
  rule: CoursePageRule | null
  grades: CoursePageGrade[]
}
