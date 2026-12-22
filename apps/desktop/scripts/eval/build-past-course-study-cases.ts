/**
 * Builds study eval cases (`<eval-set>/_study/<id>/study-case.json`) from a course saved by the past-course
 * read (`bench/past-course-read.ts`): the course's content list and its own pages, read with the app's HTML
 * reader, so a case holds the text the app would hold. Course text stays in the private eval-set folder,
 * never in the repository.
 *
 *   npx tsx apps/desktop/scripts/eval/build-past-course-study-cases.ts <eval-set> <past-courses>/<date>
 *
 * A rebuild refreshes the course text and the test's own words only. The expected concepts, the answer key
 * and the notes are kept: they are written by hand, the concepts before the model's answers are recorded and
 * the key after, blind to those answers (docs/quality/process.md, the study eval).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { extractTextFromHtml } from '../../electron/services/autofill/portal/documents/document-extractor'
import type { StudyEvalCase, StudyEvalUnit } from '../../electron/services/autofill/eval/study-eval'

/** Where the test's own words come from: a D2L quiz's description, a page's opening lines, or a whole page. */
type AboutFrom = { quizId: number } | { topicId: number; opening: true } | { topicId: number }

interface CaseSpec {
  id: string
  courseDir: string
  ou: string
  exam: { title: string; about: AboutFrom }
  /** Content topic ids, grouped as the course's own modules group them. */
  units: number[][]
}

const ECON321 = { courseDir: 'econ-321-351-introduction-to-statistics-1370-f', ou: '199932' }
const ORIENTATION = [4642381, 4642383, 4642384, 4642385]
const PREP = { quiz3: 4642395, quiz4: 4642400, quiz5: 4642405 }

// Every test of the one saved Fall 2026 course whose own pages hold what its tests are on. Of the other three,
// two list no test and one tests slides, video and an e-book the read could not save (docs/quality/benchmark.md).
const CASES: CaseSpec[] = [
  { id: 'real-econ321-orientation-quiz', ...ECON321, exam: { title: 'Quiz: Class Orientation Quiz', about: { quizId: 375824 } }, units: [ORIENTATION] },
  { id: 'real-econ321-quiz3', ...ECON321, exam: { title: 'Quiz #3', about: { topicId: PREP.quiz3, opening: true } }, units: [[PREP.quiz3]] },
  { id: 'real-econ321-quiz4', ...ECON321, exam: { title: 'Quiz #4', about: { topicId: PREP.quiz4, opening: true } }, units: [[PREP.quiz4]] },
  { id: 'real-econ321-quiz5', ...ECON321, exam: { title: 'Quiz #5', about: { topicId: PREP.quiz5, opening: true } }, units: [[PREP.quiz5]] },
  { id: 'real-econ321-final-exam', ...ECON321, exam: { title: 'Final Exam', about: { topicId: 4642410 } }, units: [[PREP.quiz3], [PREP.quiz4], [PREP.quiz5]] }
]

interface TocTopic {
  Identifier: string
  Title: string
  Url?: string
}
interface TocModule {
  Title: string
  Topics?: TocTopic[]
  Modules?: TocModule[]
}
interface SavedResponse {
  path: string
  file: string
  mime: string
}

class SavedCourse {
  private readonly responses: SavedResponse[]
  readonly topics = new Map<number, { title: string; url: string; module: string }>()

  constructor(private readonly dir: string) {
    this.responses = (JSON.parse(readFileSync(join(dir, 'snapshot.json'), 'utf8')) as { responses: SavedResponse[] }).responses
    const walk = (mods: TocModule[]): void => {
      for (const m of mods) {
        for (const t of m.Topics ?? []) this.topics.set(Number(t.Identifier), { title: t.Title, url: t.Url ?? '', module: m.Title })
        walk(m.Modules ?? [])
      }
    }
    walk((this.json('/content/toc') as { Modules: TocModule[] }).Modules)
  }

  /** A saved response by the end of its path; the content list and pages are saved under their own paths. */
  private find(pathEnd: string): SavedResponse {
    const hit = this.responses.find((r) => decodeURIComponent(r.path).endsWith(pathEnd))
    if (!hit) throw new Error(`not saved: ${pathEnd.slice(-60)}`)
    return hit
  }

  json(pathEnd: string): unknown {
    return JSON.parse(readFileSync(join(this.dir, this.find(pathEnd).file), 'utf8'))
  }

  topicText(id: number): string {
    const t = this.topics.get(id)
    if (!t) throw new Error(`no content topic ${id}`)
    const saved = this.find(decodeURIComponent(t.url))
    if (!saved.mime.includes('html')) throw new Error(`topic ${id} is not a page`)
    return extractTextFromHtml(readFileSync(join(this.dir, saved.file), 'utf8'))
  }
}

/** A prep page opens with what its quiz covers and when, set off from the chapters below by a dashed rule. */
function opening(text: string): string {
  const rule = text.search(/^-{10,}$/m)
  return (rule > 0 ? text.slice(0, rule) : text).trim()
}

function about(course: SavedCourse, from: AboutFrom): string {
  if ('quizId' in from) {
    const quizzes = (course.json('/quizzes/') as { Objects: Array<{ QuizId: number; Description?: { Text?: { Text?: string } } }> }).Objects
    const quiz = quizzes.find((q) => q.QuizId === from.quizId)
    if (!quiz) throw new Error(`no quiz ${from.quizId}`)
    return (quiz.Description?.Text?.Text ?? '').trim()
  }
  const text = course.topicText(from.topicId)
  return 'opening' in from ? opening(text) : text
}

function courseName(dateDir: string, ou: string): string {
  const list = JSON.parse(readFileSync(join(dateDir, 'courses.json'), 'utf8')) as { courses: Array<{ ou: string; name: string }> }
  const name = list.courses.find((c) => c.ou === ou)?.name
  if (!name) throw new Error(`course ${ou} is not in courses.json`)
  return name.split(':')[0].trim()
}

function build(evalSet: string, dateDir: string): void {
  for (const spec of CASES) {
    const course = new SavedCourse(join(dateDir, spec.courseDir, 'snapshot'))
    const units: StudyEvalUnit[] = spec.units.map((ids) => ({
      title: course.topics.get(ids[0])?.module ?? '',
      sources: ids.map((id) => ({ title: course.topics.get(id)?.title ?? '', text: course.topicText(id) }))
    }))
    const dir = join(evalSet, '_study', spec.id)
    const file = join(dir, 'study-case.json')
    const kept: Partial<StudyEvalCase> = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as StudyEvalCase) : {}
    const sheet: StudyEvalCase = {
      id: spec.id,
      course: courseName(dateDir, spec.ou),
      units,
      exam: { title: spec.exam.title, about: about(course, spec.exam.about), expectedConcepts: kept.exam?.expectedConcepts ?? [] },
      answerKey: kept.answerKey ?? [],
      ...(kept.notes ? { notes: kept.notes } : {})
    }
    mkdirSync(dir, { recursive: true })
    writeFileSync(file, JSON.stringify(sheet, null, 1), { mode: 0o600 })
    const chars = units.reduce((n, u) => n + u.sources.reduce((m, s) => m + s.text.length, 0), 0)
    console.log(`${spec.id}: ${units.length} unit(s), ${chars} chars, ${sheet.exam.expectedConcepts.length} concept(s), ${sheet.answerKey.length} key(s)`)
  }
}

const [evalSet, dateDir] = process.argv.slice(2)
if (!evalSet || !dateDir) {
  console.log('usage: build-past-course-study-cases.ts <eval-set> <past-courses>/<date>')
  process.exit(2)
}
build(evalSet, dateDir)
