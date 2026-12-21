import { COURSE_PACKAGE_CHAR_BUDGET } from '../course/course-source'
import { DeliverableDetectionResult } from './deliverable-types'

/**
 * Prompt caps — exceeding them is reported as a bucket-A (context) finding. Course material is
 * selected and sized before it gets here (course-source.ts COURSE_PACKAGE_CHAR_BUDGET, measured
 * against the free key's limits), so the writer sends the whole package and does not cut it again.
 */
export const COURSE_MATERIALS_PROMPT_CHARS = COURSE_PACKAGE_CHAR_BUDGET + 4_000
export const ASSIGNMENT_PAGE_PROMPT_CHARS = 14_000

export function buildCourseMaterialsPromptBlock(
  courseContextBlock?: string,
  courseSources?: Array<{ title: string; sourceKind: string }>
): string {
  const trimmed = (courseContextBlock || '').trim()
  if (!trimmed) return ''
  const manifest =
    courseSources && courseSources.length > 0
      ? `Indexed Course Sources: ${courseSources
          .map((s) => `${s.title} (${s.sourceKind})`)
          .join('; ')}\n`
      : ''
  return `<course_materials>\n${manifest}${trimmed.slice(0, COURSE_MATERIALS_PROMPT_CHARS)}\n</course_materials>`
}

export function buildDefaultHumanSteps(detection: DeliverableDetectionResult): string[] {
  if (detection.kind === 'study-guide') {
    return [
      'Review the generated Study Guide & Formulas (.docx) and Quick-Review Cues (.md).',
      'Launch and complete the proctored/in-person exam personally (AutoFill Desk left the exam page untouched).'
    ]
  }
  if (detection.kind === 'video-script') {
    return [
      'Click "Load in Teleprompter" to rehearse your timed Teleprompter Script (.md).',
      'Record your video/audio response using the Talking-Points Sheet (.docx) as reference.',
      'Upload the final recording on the assignment submission page.'
    ]
  }
  return [
    'Review the generated files in your AutoFill Deliverables folder.',
    ...(detection.requiresRecording
      ? ['Record your presentation using the included Teleprompter Speaker Script.']
      : []),
    'Upload the final file on the assignment submission page.'
  ]
}

export const SUBSTANCE_RULES_SHARED = `SUBSTANCE & ANTI-FABRICATION STANDARDS (this is what makes the deliverable beat a generic chatbot answer):
- Anchor the ENTIRE deliverable on a SPECIFIC, concrete, real-world case study / country / community / organization. Take it from <course_materials> and <student_topic_angle> FIRST — the student's own class readings, rubric, and assignment instructions decide the case, frameworks, and terminology. Only if they name or imply none, choose a well-documented real case that fits the assignment prompt's own framing. NEVER use a vague nameless "rural communities" or "various stakeholders".
- Use the course's own frameworks, required components, and vocabulary from <course_materials> wherever they exist, and make it evident the work was built from this specific class.
- Every bullet and paragraph must carry a concrete mechanism, named actor, date, or figure. BAN vague filler such as "current research reveals significant gaps", "various factors", "stakeholders play an important role", "it is important to note".
- NEVER invent statistics, percentages, currency amounts, report titles, or publication details. Every number must come from <course_materials> or be a widely documented figure you are certain is real, cited to its true original source. If you are not certain a figure is real, make the point qualitatively instead — a fabricated number is worse than no number.
- Only cite real, nameable sources. NEVER fabricate placeholder citations like "Course Readings and Lecture Notes" or "Class Lecture Notes"; cite a course document ONLY if it actually appears in <course_materials>. Never list the same source twice.
- Never credit a claim to a source in the text ("state data shows", "as Chapter 3 explains", "a 2023 report found") unless that source is in <course_materials> or in "citations"; every source the text names must appear in "citations".
- When you apply a theory or model (a market structure, elasticity, a multiplier, an exchange-rate or policy effect), keep every claim consistent with that model's standard definition and reason out the DIRECTION of each effect step by step (who pays more or less, who gains, why). Never mix in features of a different model.
- When the instructions ask for several parts (positive AND negative effects; direct, indirect AND induced effects; an overall verdict), answer each part explicitly and label it with the instructions' own words. A softened or mitigated downside is not an upside, and an "overall assessment" states its verdict plainly.
- NEVER invent events, jobs, family, places or conversations from the student's own life: you do not know them. Where the assignment asks for personal reflection, reflect on how the course ideas change the student's view of the world and of their own choices, in general terms, with no made-up biography and no bracketed placeholders.`

