/**
 * What a draft's prose measures are checked against (`portal/writing/prose-anchor.ts`).
 *
 * The measures in prose-metrics.ts describe a draft. They pass or fail it only against an anchor:
 *   - the rubric or course's own requirements (a reading-level range, a floor of concrete detail), or
 *   - the student's own past writing: each measure is compared with what that student usually writes.
 * With no anchor the draft gets no bands, so nothing is flagged for sounding a certain way. Fixed
 * "human versus AI" bands were removed: they flagged a plain, correct paragraph for being plain.
 */

export type MetricBandStatus = 'pass' | 'warn' | 'fail'

export type MetricBandId =
  | 'mtld'
  | 'burstiness'
  | 'syntax_entropy'
  | 'signposts'
  | 'readability'
  | 'specificity'
  | 'rubric_grade'
  | 'rubric_specificity'

export interface MetricEvaluation {
  id: MetricBandId
  label: string
  value: number
  unit: string
  targetRange: string
  status: MetricBandStatus
  detail: string
}

/** The measures a band can read. prose-metrics.ts's report carries all of them. */
export interface ProseMeasures {
  wordCount: number
  sentenceCount: number
  mtld: number
  burstiness: number
  openerEntropyBits: number
  discourseMarkerPer1k: number
  fleschKincaidGrade: number
  specificityPer100: number
}

export type StudentMeasure = Exclude<keyof ProseMeasures, 'wordCount' | 'sentenceCount'>

/** The student's own past writing, reduced to what they usually write and how far a draft may stray. */
export interface StudentProseProfile {
  sampleCount: number
  measures: Partial<Record<StudentMeasure, { mean: number; tolerance: number }>>
}

/** What the rubric or the course asks for. Absent fields are not checked. */
export interface RubricAnchor {
  gradeRange?: { min: number; max: number }
  minSpecificityPer100?: number
}

export interface ProseAnchor {
  rubric?: RubricAnchor
  student?: StudentProseProfile
}

/** A draft or sample shorter than this is too short for its measures to mean anything. */
export const MIN_MEASURED_WORDS = 150
const MIN_DRAFT_WORDS = 60

/** A band's gap is the tolerance (pass), twice the tolerance (warn), or more (fail). */
const SINGLE_SAMPLE_SPREAD = 0.25
const MULTI_SAMPLE_SPREAD = 0.15
const TOLERANCE_FLOOR: Record<StudentMeasure, number> = {
  mtld: 5,
  burstiness: 0.05,
  openerEntropyBits: 0.2,
  discourseMarkerPer1k: 2,
  fleschKincaidGrade: 1,
  specificityPer100: 0.8
}

const STUDENT_BANDS: Record<StudentMeasure, { id: MetricBandId; label: string; unit: string; advice: string }> = {
  mtld: { id: 'mtld', label: 'Vocabulary range', unit: 'MTLD', advice: 'Vary word choice the way you usually do.' },
  burstiness: {
    id: 'burstiness',
    label: 'Sentence rhythm',
    unit: 'CV',
    advice: 'Mix short and long sentences the way you usually do.'
  },
  openerEntropyBits: {
    id: 'syntax_entropy',
    label: 'Sentence openings',
    unit: 'bits',
    advice: 'Open sentences with the variety you usually use.'
  },
  discourseMarkerPer1k: {
    id: 'signposts',
    label: 'Signposting words',
    unit: 'per 1k words',
    advice: 'Use transition words at the rate you usually do.'
  },
  fleschKincaidGrade: {
    id: 'readability',
    label: 'Reading level',
    unit: 'grade',
    advice: 'Keep sentence complexity near your usual level.'
  },
  specificityPer100: {
    id: 'specificity',
    label: 'Concrete detail',
    unit: 'per 100 words',
    advice: 'Use names, figures and course detail at your usual density.'
  }
}

const BAND_WEIGHT: Record<MetricBandId, number> = {
  mtld: 14,
  burstiness: 14,
  syntax_entropy: 12,
  signposts: 12,
  readability: 14,
  specificity: 14,
  rubric_grade: 10,
  rubric_specificity: 10
}
const STATUS_CREDIT: Record<MetricBandStatus, number> = { pass: 1, warn: 0.65, fail: 0.2 }

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

function statusFor(gap: number, tolerance: number): MetricBandStatus {
  if (gap <= tolerance) return 'pass'
  if (gap <= 2 * tolerance) return 'warn'
  return 'fail'
}

/**
 * The student's usual values for each measure, from their own samples. Samples under
 * MIN_MEASURED_WORDS are ignored. One sample gets a spread of a quarter of its value; several get
 * the larger of their own spread and 15% of the mean. Each measure has a floor so a near-zero
 * mean does not make a band impossible to pass.
 */
export function buildStudentProseProfile(samples: ProseMeasures[]): StudentProseProfile | undefined {
  const usable = samples.filter((s) => s.wordCount >= MIN_MEASURED_WORDS)
  if (usable.length === 0) return undefined
  const measures: StudentProseProfile['measures'] = {}
  for (const key of Object.keys(TOLERANCE_FLOOR) as StudentMeasure[]) {
    const values = usable.map((s) => s[key])
    const mean = values.reduce((a, b) => a + b, 0) / values.length
    const sd =
      values.length > 1 ? Math.sqrt(values.reduce((a, v) => a + (v - mean) ** 2, 0) / (values.length - 1)) : 0
    const relative = Math.abs(mean) * (usable.length > 1 ? MULTI_SAMPLE_SPREAD : SINGLE_SAMPLE_SPREAD)
    measures[key] = { mean: round2(mean), tolerance: round2(Math.max(sd, relative, TOLERANCE_FLOOR[key])) }
  }
  return { sampleCount: usable.length, measures }
}

/**
 * Scores a draft's measures against its anchor. Returns no bands and a score of 100 when the anchor
 * has nothing to check, or the draft is too short to measure.
 */
export function evaluateProseAnchors(
  m: ProseMeasures,
  anchor?: ProseAnchor
): { bands: MetricEvaluation[]; failingFindings: string[]; overallScore: number } {
  const bands: MetricEvaluation[] = []
  const failingFindings: string[] = []
  if (m.wordCount < MIN_DRAFT_WORDS) return { bands, failingFindings, overallScore: 100 }

  const student = anchor?.student
  if (student) {
    for (const key of Object.keys(student.measures) as StudentMeasure[]) {
      const target = student.measures[key]
      if (!target) continue
      const meta = STUDENT_BANDS[key]
      const value = m[key]
      const status = statusFor(Math.abs(value - target.mean), target.tolerance)
      const direction = value > target.mean ? 'above' : 'below'
      bands.push({
        id: meta.id,
        label: `${meta.label} (your usual)`,
        value,
        unit: meta.unit,
        targetRange: `${round2(target.mean - target.tolerance)} to ${round2(target.mean + target.tolerance)}`,
        status,
        detail:
          status === 'pass'
            ? `Close to your usual ${meta.label.toLowerCase()} (${round2(target.mean)})`
            : `${meta.label} is ${direction} your usual (${round2(target.mean)}). ${meta.advice}`
      })
      if (status === 'fail') {
        failingFindings.push(
          `${meta.label} is ${direction} your own usual level (${value} against ${round2(target.mean)}, ±${round2(target.tolerance)}). ${meta.advice}`
        )
      }
    }
  }

  const rubric = anchor?.rubric
  if (rubric?.gradeRange) {
    const { min, max } = rubric.gradeRange
    const value = m.fleschKincaidGrade
    const status: MetricBandStatus =
      value >= min && value <= max ? 'pass' : value >= min - 1.5 && value <= max + 1.5 ? 'warn' : 'fail'
    bands.push({
      id: 'rubric_grade',
      label: 'Reading level for the rubric',
      value,
      unit: 'grade',
      targetRange: `${min} to ${max}`,
      status,
      detail:
        status === 'pass'
          ? `Within the rubric's reading level (grade ${min} to ${max})`
          : `The rubric asks for grade ${min} to ${max}; this draft reads at grade ${value}. Adjust sentence complexity to that level.`
    })
    if (status === 'fail') failingFindings.push(bands[bands.length - 1].detail)
  }
  if (rubric?.minSpecificityPer100 !== undefined) {
    const floor = rubric.minSpecificityPer100
    const value = m.specificityPer100
    const status: MetricBandStatus = value >= floor ? 'pass' : value >= floor * 0.6 ? 'warn' : 'fail'
    bands.push({
      id: 'rubric_specificity',
      label: 'Concrete detail for the rubric',
      value,
      unit: 'per 100 words',
      targetRange: `at least ${floor}`,
      status,
      detail:
        status === 'pass'
          ? `Meets the rubric's concrete-detail floor (${floor} per 100 words)`
          : `The rubric asks for at least ${floor} concrete details per 100 words; this draft has ${value}. Add named sources, figures or course terms.`
    })
    if (status === 'fail') failingFindings.push(bands[bands.length - 1].detail)
  }

  let total = 0
  let weight = 0
  for (const b of bands) {
    total += BAND_WEIGHT[b.id] * STATUS_CREDIT[b.status]
    weight += BAND_WEIGHT[b.id]
  }
  const overallScore = weight === 0 ? 100 : Math.max(0, Math.min(100, Math.round((100 * total) / weight)))
  return { bands, failingFindings, overallScore }
}
