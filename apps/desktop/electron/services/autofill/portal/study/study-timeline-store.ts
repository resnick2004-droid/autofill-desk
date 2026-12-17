/**
 * The study timeline on disk (PLAN.md S2): the exams found and added, the day-by-day plans and
 * their done marks, in one file under the app's data folder:
 *
 *   <baseDir>/study/timeline.json
 *
 * No `electron` import: the caller gives the folder, so tests and the offline eval run standalone.
 * A missing or damaged file reads as an empty timeline; nothing here throws.
 */
import { join } from 'path'
import { readJsonFile, writeJsonAtomic } from '../../storage/json-file'
import { emptyTimeline, type StudyTimeline } from './study-planner'

const STUDY_DIR = 'study'

function validTimeline(v: unknown): v is StudyTimeline {
  const t = v as Partial<StudyTimeline> | null
  return Boolean(t && t.version === 1 && typeof t.dailyMinutes === 'number' && Array.isArray(t.manual) && Array.isArray(t.dismissed) && Array.isArray(t.exams) && Array.isArray(t.plans))
}

export class StudyTimelineStore {
  private readonly root: string

  constructor(baseDir: string) {
    this.root = join(baseDir, STUDY_DIR)
  }

  filePath(): string {
    return join(this.root, 'timeline.json')
  }

  load(nowMs: number): StudyTimeline {
    const v = readJsonFile(this.filePath())
    return validTimeline(v) ? v : emptyTimeline(nowMs)
  }

  /** Never throws; false when the file could not be written. */
  save(timeline: StudyTimeline): boolean {
    return writeJsonAtomic(this.filePath(), timeline)
  }
}
