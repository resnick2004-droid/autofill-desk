/**
 * The Study tab's bridge (PLAN.md S5): each request is checked here and handed to the study
 * service. Nothing in it reaches the portal, a model or the network: Study reads what the app
 * already saved and writes only its own local files.
 */
import { ipcMain } from 'electron'
import { STUDY_CHANNELS, type StudyAdaptation, type StudyRecall } from '@copilot/shared'
import type { StudyService } from '../services/autofill/portal/study/study-service'

const RECALLS: readonly StudyRecall[] = ['again', 'hard', 'good', 'easy']
const ADAPTATIONS: readonly StudyAdaptation[] = ['simpler', 'example', 'quiz-me', 'shorter', 'longer', 'reset']

const text = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '')
const fields = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})
const optional = (v: unknown, max: number): string | undefined => text(v, max) || undefined
const numberOf = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)

/** What each channel does with what it was sent (no Electron in it, so the tests call it directly). */
export type StudyRequestHandler = (...args: unknown[]) => unknown

export function studyRequestHandlers(study: StudyService): Record<string, StudyRequestHandler> {
  return {
    [STUDY_CHANNELS.OVERVIEW]: () => study.overview(),

    [STUDY_CHANNELS.ADD_EXAM]: (raw: unknown) => {
      const f = fields(raw)
      const weightPercent = numberOf(f.weightPercent)
      return study.addExam({ course: text(f.course, 200).trim(), title: text(f.title, 200).trim(), at: text(f.at, 40).trim(), ...(weightPercent !== undefined ? { weightPercent } : {}) })
    },

    [STUDY_CHANNELS.DISMISS_EXAM]: (examId: unknown) => study.dismissExam(text(examId, 500)),

    [STUDY_CHANNELS.SET_DAILY_MINUTES]: (minutes: unknown) => study.setDailyMinutes(numberOf(minutes) ?? 60),

    [STUDY_CHANNELS.MARK_BLOCK]: (examId: unknown, blockId: unknown, done: unknown) => study.markBlock(text(examId, 500), text(blockId, 200), done === true),

    [STUDY_CHANNELS.COURSE]: (course: unknown) => study.course(text(course, 200)),

    [STUDY_CHANNELS.SESSION]: (raw: unknown) => {
      const f = fields(raw)
      const examId = optional(f.examId, 500)
      const minutes = numberOf(f.minutes)
      return study.session({ course: text(f.course, 200), ...(examId ? { examId } : {}), ...(minutes !== undefined ? { minutes } : {}) })
    },

    [STUDY_CHANNELS.ANSWER]: (raw: unknown) => {
      const f = fields(raw)
      // An answer that is not one the app knows moves nothing
      const recalls = (Array.isArray(f.recalls) ? f.recalls.slice(0, 200) : []).flatMap((r) => RECALLS.filter((known) => known === r))
      return study.answer({ course: text(f.course, 200), topicId: text(f.topicId, 300), recalls })
    },

    [STUDY_CHANNELS.ADAPT]: (raw: unknown) => {
      const f = fields(raw)
      const adaptation = ADAPTATIONS.find((a) => a === f.adaptation)
      return adaptation ? study.adapt({ course: text(f.course, 200), adaptation }) : study.course(text(f.course, 200))
    },

    [STUDY_CHANNELS.GUIDE]: (raw: unknown) => {
      const f = fields(raw)
      const examId = optional(f.examId, 500)
      return study.guide({ course: text(f.course, 200), ...(examId ? { examId } : {}) })
    },

    [STUDY_CHANNELS.EXPORT_SHEET]: (raw: unknown) => {
      const f = fields(raw)
      const examId = optional(f.examId, 500)
      return study.exportSheet({ course: text(f.course, 200), ...(examId ? { examId } : {}) })
    },

    [STUDY_CHANNELS.SAVE_NOTE]: (raw: unknown) => {
      const f = fields(raw)
      const id = optional(f.id, 200)
      const topicId = optional(f.topicId, 300)
      return study.saveNote({ course: text(f.course, 200), ...(id ? { id } : {}), title: text(f.title, 200), body: text(f.body, 4000), ...(topicId ? { topicId } : {}), useInAssignments: f.useInAssignments !== false })
    },

    [STUDY_CHANNELS.DELETE_NOTE]: (raw: unknown) => {
      const f = fields(raw)
      return study.deleteNote({ course: text(f.course, 200), id: text(f.id, 200) })
    },

    [STUDY_CHANNELS.PRACTICE]: (raw: unknown) => study.practice(text(fields(raw).course, 200)),

    [STUDY_CHANNELS.PRACTICE_QUIZ]: (raw: unknown) => {
      const f = fields(raw)
      const examId = optional(f.examId, 500)
      const unitId = optional(f.unitId, 300)
      const size = numberOf(f.size)
      return study.practiceQuiz({ course: text(f.course, 200), ...(examId ? { examId } : {}), ...(unitId ? { unitId } : {}), ...(size !== undefined ? { size } : {}) })
    },

    [STUDY_CHANNELS.PRACTICE_ANSWER]: (raw: unknown) => {
      const f = fields(raw)
      const selfRating = RECALLS.find((r) => r === f.selfRating)
      return study.practiceAnswer({ course: text(f.course, 200), itemId: text(f.itemId, 200), response: text(f.response, 2000), ...(selfRating ? { selfRating } : {}) })
    },

    [STUDY_CHANNELS.COURSE_PAGE]: (course: unknown) => study.coursePage(text(course, 200)),

    [STUDY_CHANNELS.STAR]: (raw: unknown) => {
      const f = fields(raw)
      return study.star({ course: text(f.course, 200), entryId: text(f.entryId, 200), starred: f.starred === true })
    },
  }
}

export function registerStudyIpcHandlers(study: StudyService): void {
  for (const [channel, handler] of Object.entries(studyRequestHandlers(study))) ipcMain.handle(channel, (_event, ...args: unknown[]) => handler(...args))
}
