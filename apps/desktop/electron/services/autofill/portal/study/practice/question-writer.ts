/**
 * The model that writes a unit's practice, and the one that grades a written answer. Both go through
 * the router with the student's own key; nothing they return is trusted until `question-check.ts` has
 * passed it (a question) or the student has read the source beside it (a grade).
 * Quote first: the schema asks for the anchor before the question, so the question is written to fit a quoted
 * fact rather than a fact being found for a question. The right pick of a multiple-choice or true/false question is
 * a choice number or a boolean, which cannot hold a quote; a model that put a quote in the answer slot of those
 * formats lost the question to the malformed check. No `electron` import.
 */
import { Type, type Schema } from '@google/genai'
import { parseSolverJsonWithRepair } from '../../../calc-engine'
import { generateStructuredJson, type LlmJsonRequest } from '../../../llm-router'
import { withRateLimitPause } from '../../../rate-limit'
import type { PracticeDraft, PracticeItem } from './practice-types'

/** Part of every unit's hash: a change of prompt or schema asks the model again. */
export const WRITER_VERSION = 8
/**
 * Characters of source text one call is shown, shared among the unit's sources. A chapter runs to 100,000 characters
 * and more; at 36,000 the model saw only the front of each source and wrote its questions from the slides.
 */
export const WRITER_READ_CHARS = 120_000
export const QUESTIONS_PER_UNIT = 16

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

/** The writer's questions, and how many questions the test says it has (the description's own number; absent when it names none). */
export type DraftList = PracticeDraft[] & { testQuestions?: number }
export type PracticeWriterFn = (req: WriterRequest) => Promise<DraftList | null>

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
          sourceId: { type: Type.STRING },
          anchor: { type: Type.STRING },
          conceptId: { type: Type.STRING },
          format: { type: Type.STRING, enum: ['multiple-choice', 'true-false', 'numeric', 'short-answer'] },
          stem: { type: Type.STRING },
          choices: { type: Type.ARRAY, items: { type: Type.STRING } },
          correctChoice: { type: Type.INTEGER },
          isTrue: { type: Type.BOOLEAN },
          answer: { type: Type.STRING },
          expression: { type: Type.STRING },
          explanation: { type: Type.STRING }
        },
        required: ['sourceId', 'anchor', 'conceptId', 'format', 'stem', 'explanation']
      }
    }
  },
  required: ['questions']
}
// testQuestions is read from the test's own description, so a quiz is as long as the test it practises for
const WRITER_SCHEMA: Schema = { ...SCHEMA, properties: { testLengthWords: { type: Type.STRING }, testQuestions: { type: Type.INTEGER }, ...SCHEMA.properties } }

const WRITER_SYSTEM = [
  'You write practice questions for ONE unit of a student\'s course, using only the documents given.',
  'Write each question FROM A QUOTE: choose a fact the documents state, copy "anchor" (12 to 140 characters, word for word from that document, with its sourceId), then write the question "stem" that this fact answers, and its right pick.',
  'The right pick (the right choice, true or false, or the words of a short answer) must be stated in the document within a few sentences of the anchor. A question about an example you invent, whose answer the documents never state, is thrown away.',
  'A question without a word-for-word anchor is thrown away. "conceptId" is the id of the listed concept the question is about.',
  'Formats: multiple-choice (3 to 5 "choices", the others plausible but wrong; "correctChoice" is the number of the right one, counting from 0; no "answer"), true-false ("isTrue" is true or false; no "answer"), numeric ("expression" is arithmetic that gives the answer, "answer" is the number), short-answer ("answer" is a one or two sentence model answer).',
  'Write in the format the test is described to have: its question types, its length, and what it allows (a calculator or "problems" allows numeric questions worked from numbers the documents give, beside the other formats the description names, and never makes every question numeric; closed book means recall of what the documents state). Use the formats the description names, and use short-answer only when it names written answers or says nothing. If the test description says nothing about its format, mix multiple-choice and short-answer.',
  'When the test is for a named week, chapter, module or topic, ask only about that part: a document that also covers other weeks or chapters is no reason to ask about them.',
  '"testLengthWords" is the words of the line "The test:" that state how many questions the test has (copied exactly, for example "Ten questions"), or "" when that line states no number of questions; "testQuestions" is that number, or 0. The number of questions you are asked to write below is not the test\'s length.',
  'Every named theory, method, perspective, policy, term or person that a document gives a heading or a defined name to is a topic a test can ask about: give each such topic one question before any topic gets a second, even when it is not in the concept list (then use the listed concept it sits under).',
  'Draw the questions from every document that teaches something, the readings as well as the slides, and from the whole of each document, not its first pages.',
  'A true-false "stem" is a statement that is true or false, never a question. A short-answer "stem" asks for one fact, and its "answer" states exactly that fact (a term, a number or one sentence), not the passage around it.',
  'Ask only about the subject the documents teach. Never ask about the page itself: which week or chapter it belongs to, who holds the copyright, due dates, or how to open a file.',
  'Copy "anchor" exactly as printed, even where the print has a misspelling or a stray mark (do not correct it), and as one unbroken stretch of one document, never two places joined.',
  '"explanation" is one or two sentences from the documents on why the answer is right.',
  `Return ${QUESTIONS_PER_UNIT} questions (fewer only when the documents hold fewer distinct facts) that cover different concepts, as JSON: {"testLengthWords":string,"testQuestions":number,"questions":[{"sourceId","anchor","conceptId","format","stem","choices","correctChoice","isTrue","answer","expression","explanation"}]}.`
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
  const cut = shares(sources.map((s) => s.text.length), WRITER_READ_CHARS)
  return sources.map((s, i) => `<document id="${s.id.replace(/"/g, "'")}" title="${s.title.replace(/"/g, "'")}">\n${s.text.slice(0, cut[i])}\n</document>`).join('\n')
}

/** How many characters each source keeps: a short source in full, its unused share going to the longer ones. */
export function shares(lengths: readonly number[], budget: number): number[] {
  const out = lengths.map(() => 0)
  let left = budget
  const order = lengths.map((len, i) => ({ len, i })).sort((a, b) => a.len - b.len)
  order.forEach(({ len, i }, k) => {
    const take = Math.min(len, Math.floor(left / (order.length - k)))
    out[i] = take
    left -= take
  })
  return out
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
      geminiSchema: WRITER_SCHEMA,
      thinkingLevel: 'LOW',
      maxOutputTokens: 8192
    })
    const parsed = parseSolverJsonWithRepair(text).parsed as { questions?: unknown; testQuestions?: unknown; testLengthWords?: unknown } | null
    const list = parsed?.questions
    if (!Array.isArray(list)) return null
    // The number counts only when the words that state it are in the test's own description
    const words = typeof parsed?.testLengthWords === 'string' ? parsed.testLengthWords.trim().toLowerCase() : ''
    const stated = words.length >= 3 && req.testAbout.toLowerCase().includes(words) && typeof parsed?.testQuestions === 'number' && Number.isFinite(parsed.testQuestions) ? Math.round(parsed.testQuestions) : 0
    return draftsFromList(list, stated)
  }
}

/**
 * The drafts a model's list holds. The pick of a multiple-choice or true/false question is read only from its own
 * field (a choice number, a boolean); a missing or out-of-range pick leaves the answer empty and the check drops
 * the question rather than guessing one.
 */
export function draftsFromList(list: readonly unknown[], stated = 0): DraftList {
  const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)
  const drafts: DraftList = list
    .filter((q): q is Record<string, unknown> => Boolean(q) && typeof q === 'object')
    .map((q) => {
      const choices = Array.isArray(q.choices) ? q.choices.filter((c): c is string => typeof c === 'string') : undefined
      const format = str(q.format)
      const pick = typeof q.correctChoice === 'number' && Number.isInteger(q.correctChoice) ? choices?.[q.correctChoice] : undefined
      const answer = format === 'multiple-choice' ? pick : format === 'true-false' ? (typeof q.isTrue === 'boolean' ? String(q.isTrue) : undefined) : typeof q.answer === 'number' ? String(q.answer) : str(q.answer)
      return { conceptId: str(q.conceptId), sourceId: str(q.sourceId), anchor: str(q.anchor), format, answer, stem: str(q.stem), choices, expression: str(q.expression), explanation: str(q.explanation) }
    })
  if (stated > 0) drafts.testQuestions = stated
  return drafts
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
