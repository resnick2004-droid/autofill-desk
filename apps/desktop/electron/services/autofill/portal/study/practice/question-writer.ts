/**
 * The model that writes a unit's practice, and the one that grades a written answer. Both go through
 * the router with the student's own key; nothing they return is trusted until `question-check.ts` has
 * passed it (a question) or the student has read the source beside it (a grade).
 * Answer first: the schema asks for the right answer and its anchor before the question, so the question is
 * written to fit a quoted fact rather than a fact being found for a question. No `electron` import.
 */
import { Type, type Schema } from '@google/genai'
import { parseSolverJsonWithRepair } from '../../../calc-engine'
import { generateStructuredJson, type LlmJsonRequest } from '../../../llm-router'
import { withRateLimitPause } from '../../../rate-limit'
import type { PracticeDraft, PracticeItem } from './practice-types'

/** Part of every unit's hash: a change of prompt or schema asks the model again. */
export const WRITER_VERSION = 1
/** Characters of source text one call is shown, shared among the unit's sources. */
export const WRITER_READ_CHARS = 36_000
export const QUESTIONS_PER_UNIT = 10

export interface WriterSource {
  id: string
  title: string
  text: string
}

export interface WriterRequest {
  unitTitle: string
  sources: WriterSource[]
  /** The unit's concepts: the model names one for each question. */
  concepts: Array<{ id: string; title: string }>
  /** What the test is said to be like (the portal's own words about it); empty when nothing is known. */
  testAbout: string
}

export type PracticeWriterFn = (req: WriterRequest) => Promise<PracticeDraft[] | null>

export type WrittenGrade = { correct: boolean; feedback: string }
export type WrittenGraderFn = (item: PracticeItem, response: string, passage: string) => Promise<WrittenGrade | null>

const SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    questions: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          answer: { type: Type.STRING },
          sourceId: { type: Type.STRING },
          anchor: { type: Type.STRING },
          conceptId: { type: Type.STRING },
          format: { type: Type.STRING, enum: ['multiple-choice', 'true-false', 'numeric', 'short-answer'] },
          stem: { type: Type.STRING },
          choices: { type: Type.ARRAY, items: { type: Type.STRING } },
          expression: { type: Type.STRING },
          explanation: { type: Type.STRING }
        },
        required: ['answer', 'sourceId', 'anchor', 'conceptId', 'format', 'stem', 'explanation']
      }
    }
  },
  required: ['questions']
}

const WRITER_SYSTEM = [
  'You write practice questions for ONE unit of a student\'s course, using only the documents given.',
  'Write each question ANSWER FIRST: choose a fact the documents state, copy "anchor" (12 to 140 characters, word for word from that document, with its sourceId), write "answer", then write the question "stem" that this answer is right for.',
  'A question without a word-for-word anchor is thrown away. "conceptId" is the id of the listed concept the question is about.',
  'Formats: multiple-choice (3 to 5 "choices", the "answer" is exactly one of them, the others plausible but wrong), true-false ("answer" is "true" or "false"), numeric ("expression" is arithmetic that gives the answer, "answer" is the number), short-answer ("answer" is a one or two sentence model answer).',
  'Write in the format the test is described to have. If the test description says nothing about its format, mix multiple-choice and short-answer.',
  '"explanation" is one or two sentences from the documents on why the answer is right.',
  `Return at most ${QUESTIONS_PER_UNIT} questions that cover different concepts, as JSON: {"questions":[{"answer","sourceId","anchor","conceptId","format","stem","choices","expression","explanation"}]}.`
].join('\n')

const GRADER_SYSTEM = [
  'You grade ONE written answer from a student against a model answer and the passage of the course it comes from.',
  'The answer is correct when it says what the model answer says, in any words; wrong when it misses or contradicts it. Be strict about facts and relaxed about wording.',
  '"feedback" is one sentence for the student naming what is missing or wrong, using the passage. Return JSON: {"correct":boolean,"feedback":string}.'
].join('\n')

export interface ModelDeps {
  apiKey: string
  backupApiKey?: string
  signal: AbortSignal
  /** One call, no waiting out a rate limit (background writing); the grader of a live answer may wait. */
  pauseOnRateLimit?: boolean
  endpointOverride?: LlmJsonRequest['endpointOverride']
}

async function ask(deps: ModelDeps, req: Omit<LlmJsonRequest, 'apiKey' | 'backupApiKey' | 'signal' | 'endpointOverride' | 'tier' | 'taskRole'>): Promise<string> {
  const call = (): ReturnType<typeof generateStructuredJson> =>
    generateStructuredJson({ apiKey: deps.apiKey, backupApiKey: deps.backupApiKey, tier: 'turbo', taskRole: 'scan', signal: deps.signal, endpointOverride: deps.endpointOverride, ...req })
  const res = deps.pauseOnRateLimit === false ? await call() : await withRateLimitPause(call, deps.signal, {})
  return res.text
}

/** The document block the writer reads: each source in turn, cut so all of them fit the budget. */
export function documentsBlock(sources: readonly WriterSource[]): string {
  const each = Math.max(2_000, Math.floor(WRITER_READ_CHARS / Math.max(1, sources.length)))
  return sources.map((s) => `<document id="${s.id.replace(/"/g, "'")}" title="${s.title.replace(/"/g, "'")}">\n${s.text.slice(0, each)}\n</document>`).join('\n')
}

export function createPracticeWriter(deps: ModelDeps): PracticeWriterFn {
  return async (req) => {
    const text = await ask(deps, {
      systemInstruction: WRITER_SYSTEM,
      cacheableContext: documentsBlock(req.sources),
      promptText: [
        `Unit: ${req.unitTitle}`,
        `Concepts: ${JSON.stringify(req.concepts)}`,
        `The test: ${req.testAbout.trim() || '(nothing is known about its format)'}`,
        'Write the practice questions.'
      ].join('\n'),
      geminiSchema: SCHEMA,
      thinkingLevel: 'LOW',
      maxOutputTokens: 8192
    })
    const list = (parseSolverJsonWithRepair(text).parsed as { questions?: unknown } | null)?.questions
    if (!Array.isArray(list)) return null
    const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)
    return list
      .filter((q): q is Record<string, unknown> => Boolean(q) && typeof q === 'object')
      .map((q) => ({
        conceptId: str(q.conceptId),
        sourceId: str(q.sourceId),
        anchor: str(q.anchor),
        format: str(q.format),
        answer: typeof q.answer === 'number' ? String(q.answer) : str(q.answer),
        stem: str(q.stem),
        choices: Array.isArray(q.choices) ? q.choices.filter((c): c is string => typeof c === 'string') : undefined,
        expression: str(q.expression),
        explanation: str(q.explanation)
      }))
  }
}

export function createWrittenGrader(deps: ModelDeps): WrittenGraderFn {
  return async (item, response, passage) => {
    const text = await ask(deps, {
      systemInstruction: GRADER_SYSTEM,
      cacheableContext: `<passage source="${item.sourceTitle.replace(/"/g, "'")}">\n${passage.slice(0, 2_000)}\n</passage>`,
      promptText: `Question: ${item.stem}\nModel answer: ${item.answer}\nStudent's answer: ${response.slice(0, 1_200)}\nGrade it.`,
      geminiSchema: { type: Type.OBJECT, properties: { correct: { type: Type.BOOLEAN }, feedback: { type: Type.STRING } }, required: ['correct', 'feedback'] },
      thinkingLevel: 'LOW',
      maxOutputTokens: 400
    })
    const parsed = parseSolverJsonWithRepair(text).parsed as { correct?: unknown; feedback?: unknown } | null
    if (!parsed || typeof parsed.correct !== 'boolean') return null
    return { correct: parsed.correct, feedback: typeof parsed.feedback === 'string' ? parsed.feedback.slice(0, 300) : '' }
  }
}
