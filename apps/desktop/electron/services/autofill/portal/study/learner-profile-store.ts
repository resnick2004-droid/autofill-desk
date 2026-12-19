/**
 * The learner profile on disk (PLAN.md S3): per course, what the student asked for and how well
 * each topic is known, in one file under the app's data folder:
 *
 *   <baseDir>/study/learner-profile.json
 *
 * No `electron` import. A missing or damaged file reads as an empty profile, a damaged part of it
 * as that part's defaults (`cleanProfile`); nothing here throws.
 */
import { join } from 'path'
import { readJsonFile, writeJsonAtomic } from '../../storage/json-file'
import { cleanProfile, emptyProfile, type LearnerProfile } from './learner-profile'

export class LearnerProfileStore {
  private readonly root: string

  constructor(baseDir: string) {
    this.root = join(baseDir, 'study')
  }

  filePath(): string {
    return join(this.root, 'learner-profile.json')
  }

  load(nowMs: number): LearnerProfile {
    return cleanProfile(readJsonFile(this.filePath()), nowMs) ?? emptyProfile(nowMs)
  }

  /** Never throws; false when the file could not be written. */
  save(profile: LearnerProfile): boolean {
    return writeJsonAtomic(this.filePath(), profile)
  }
}
