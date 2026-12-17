/**
 * Write + Check stages for open writing in a text box (discussion posts, journals, short answers —
 * goals.md §3 "Draft in place"). Reuses spec-coverage.ts; never a second requirement system.
 *
 *  1. Requirement list — the writing prompt (the topic text, cut away from navigation and classmates'
 *     posts) + any discussion/rubric document grounding read → `prepareSpecPlan` (≤1 Lite call,
 *     cached by prompt hash). Kinds: content (each question), format (length, citations), student
 *     steps (reply to classmates, attend…: never done by the app).
 *  2. Steer — the solver context gets the checklist, an explicit length target (the prompt's own, or
 *     a sensible default for the kind of writing) and a specificity instruction naming the course
 *     sources grounding actually read.
 *  3. Check — after the post is written (editor fill or saved draft): requirement coverage via
 *     `checkSpecCoverage` (deterministic first, ≤1 Lite judge call only for undecided items) and a
 *     deterministic specificity check (does the post name a grounded source or a concrete detail of
 *     its content?). Results go to the item note, the log and the `spec_coverage` / `writing_check`
 *     flight events the scorecard reads.
 *
 * Universal: page vocabulary, document titles and text statistics only — no site markup or URLs.
 * Never throws (model failures degrade to "not measured").
 */
import { STUDENT_NOTES_SOURCE_KIND } from '../course/course-source'
import { detectCourseWideScope, isAdministrativeSource } from '../course/course-span'
import type { DeliverableBlueprint } from '../deliver/deliverable-engine'
import type { OpenWritingKind, OpenWritingTask } from './open-writing'
import {
  checkSpecCoverage,
  keyTerms,
  parseCountRequirement,
  prepareSpecPlan,
  type CoverageReport,
  type CoverageSummary,
  type SpecPlan,
  type SpecRequirement,
  type SpecSourceCandidate
} from '../deliver/spec-coverage'

type SpecDeps = Omit<Parameters<typeof prepareSpecPlan>[0], 'assignmentTitle' | 'pageText' | 'snippets' | 'groundedTitles' | 'cacheDir' | 'minPageChars'>

// ── Grounded sources (what the app actually read) ───────────────────────────────────────────────

export interface GroundedSourceText {
  title: string
  sourceKind: string
  text: string
}

/** Splits a `<course_materials>` grounding block into its sources (`[Source N | kind] Title`). Pure. */
export function parseGroundingBlock(block: string): GroundedSourceText[] {
  const out: GroundedSourceText[] = []
  const body = String(block || '')
    .replace(/^[\s\S]*?<course_materials[^>]*>\s*/i, '')
    .replace(/<\/course_materials>[\s\S]*$/i, '')
  const re = /^\[Source \d+ \| ([^\]]+)\] ([^\n]*)\n/gm
  const heads = [...body.matchAll(re)]
  heads.forEach((m, i) => {
    const start = (m.index ?? 0) + m[0].length
    const end = i + 1 < heads.length ? heads[i + 1].index ?? body.length : body.length
    const title = m[2].trim()
    // The student's own study notes are read by the writer but are not one of the course's sources
    if (title && m[1].trim() !== STUDENT_NOTES_SOURCE_KIND) out.push({ title, sourceKind: m[1].trim(), text: body.slice(start, end).trim() })
  })
  return out
}

// ── The prompt ──────────────────────────────────────────────────────────────────────────────────

/** A line that starts the posting area / thread list (a compose button, list controls). */
const PROMPT_CUT_RE =
  /^(?:start\s+a\s+new\s+thread|new\s+thread|create\s+(?:a\s+)?(?:new\s+)?(?:thread|post|topic|discussion)|add\s+(?:a\s+)?(?:new\s+)?(?:discussion\s+topic|discussion|post|entry|reply)|reply\s+to\s+(?:this\s+)?(?:thread|topic|post|discussion)|write\s+a\s+reply|reply|filter\s+by|sort\s+by|search\s+(?:entries|posts|threads)|there\s+are\s+no\s+(?:threads|posts|replies|entries)|\d+\s+(?:replies|posts|threads|entries)\b)/i
/** A post header ("Ana posted Dec 8, 2026 9:30 AM", "replied 2 days ago"): other people's writing follows. */
const POSTED_RE =
  /\b(?:posted|replied|wrote)\b.{0,40}\b(?:\d{1,2}:\d{2}|ago|yesterday|today|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{1,2})/i
/** Availability / housekeeping lines that carry no requirement. */
const META_LINE_RE =
  /^(?:due|available|access\s+restricted|ends?|starts?|start\s+date|end\s+date|closes?|opens?|last\s+(?:visited|modified)|subscribed?|unsubscribe|show\s+description|hide\s+description|contains\s+unread|\d+\s+(?:unread|views?))\b/i
const MAX_PROMPT_CHARS = 4000

function cleanPageLine(line: string): string {
  return line
    // Field markers; quoted attributes may contain "]" (a placeholder like "Search Module 10: [Title]")
    .replace(/\[\[[A-Z]+ (?:[^"\]]|"[^"]*")*\]\]/g, ' ')
    .replace(/\[IMG:[^\]]*\]/g, ' ')
    .replace(/\[ALREADY SELECTED:[^\]]*\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function isProseLine(line: string): boolean {
  const words = line.split(/\s+/).filter(Boolean).length
  if (words >= 8) return true
  return words >= 3 && /[.?!:)"”]$/.test(line)
}

/**
 * The writing prompt out of a topic page's text: prose lines before the compose button / thread
 * list, without navigation, availability lines or classmates' posts. Falls back to the cleaned page
 * text when no prompt-shaped segment exists. Pure.
 */
export function extractWritingPrompt(pageText: string): string {
  const lines = String(pageText || '').split('\n').map(cleanPageLine)
  const segments: string[][] = []
  let current: string[] = []
  for (const line of lines) {
    if (!line) continue
    if (POSTED_RE.test(line) && line.split(/\s+/).length <= 14) break
    if (PROMPT_CUT_RE.test(line) && line.split(/\s+/).length <= 8) {
      segments.push(current)
      current = []
      continue
    }
    if (META_LINE_RE.test(line) || !isProseLine(line)) continue
    if (!current.includes(line)) current.push(line)
  }
  segments.push(current)
  const chosen = segments.find((s) => s.join(' ').length >= 60) ?? segments.sort((a, b) => b.join(' ').length - a.join(' ').length)[0] ?? []
  const prompt = chosen.join('\n').trim()
  if (prompt.length >= 40) return prompt.slice(0, MAX_PROMPT_CHARS)
  return lines.filter(Boolean).join('\n').slice(0, 6000)
}

// ── Student steps & length ──────────────────────────────────────────────────────────────────────

const COUNT_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6 }
const OPTIONAL_RE = /\b(optional(?:ly)?|you\s+(?:can|may)(?:\s+choose\s+to)?|if\s+you\s+(?:like|want|wish)|encouraged\s+to|feel\s+free)\b/i
/** Replying to / commenting on other students' posts (the app writes only the student's own post). */
const REPLY_STEP_RE =
  /\b(repl(?:y|ies)|respond|responses?|comment|follow\s+up)\b[^.?!]{0,80}?\b(classmates?|peers?|other\s+students?|fellow\s+students?|others|(?:their|other)\s+posts?|two\s+posts|\d+\s+posts)\b|\b(classmates?|peers?)['’]?\s+posts?\b[^.?!]{0,30}\brepl/i
/** Other things only the student can do. */
const OTHER_STUDENT_STEP_RE =
  /\b(attend|present\s+(?:it\s+)?(?:live|in\s+class)|record\s+(?:a\s+)?(?:video|yourself|audio)|meet\s+with|sign\s+up|peer\s+review|bring\s+(?:it|your)\s+to\s+class)\b/i
/** Posting mechanics and deadlines: already covered by "review it and post it yourself". */
const POSTING_MECHANICS_RE =
  /\b(click|press|select|start\s+(?:a\s+)?new\s+thread|submit|post\s+(?:it|your|by|before)|update|save|publish|due|deadline|by\s+(?:mon|tue|wed|thu|fri|sat|sun)\w*|by\s+\d|late)\b/i

/** True for a requirement the student must do themselves (reply to classmates, attend…). Pure. */
export function isWritingStudentStep(text: string): boolean {
  return REPLY_STEP_RE.test(text) || OTHER_STUDENT_STEP_RE.test(text)
}

function sentencesOf(text: string): string[] {
  return text.split(/(?<=[.?!])\s+|\n+/).map((s) => s.trim()).filter(Boolean)
}

/** Student-only steps stated in the prompt, as short plain next steps ("reply to 2 classmates"). Pure. */
export function extractStudentStepsFromPrompt(promptText: string): string[] {
  const steps: string[] = []
  for (const sentence of sentencesOf(promptText)) {
    if (REPLY_STEP_RE.test(sentence)) {
      const n = sentence.match(/\b(one|two|three|four|five|six|\d)\s+(?:(?:of\s+)?(?:your|other|different|fellow)\s+)?(?:classmates?|peers?|students?|posts?|others)\b/i)
      const count = n ? COUNT_WORDS[n[1].toLowerCase()] ?? Number(n[1]) : 0
      const who = /\bpeers?\b/i.test(sentence) && !/\bclassmates?\b/i.test(sentence) ? 'peer' : 'classmate'
      const step = count > 0 ? `reply to ${count} ${who}${count === 1 ? '' : 's'}` : `follow up with ${who}s`
      steps.push(OPTIONAL_RE.test(sentence) && count === 0 ? `(optional) ${step}` : step)
    } else {
      if (OTHER_STUDENT_STEP_RE.test(sentence)) steps.push(clip(sentence, 80).replace(/[.!?]+$/, ''))
    }
  }
  return dedupeSteps(steps)
}

function clip(s: string, n: number): string {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > n ? `${t.slice(0, n - 1)}…` : t
}

function sameStep(a: string, b: string): boolean {
  const ta = keyTerms(a)
  const tb = keyTerms(b)
  if (ta.size === 0 || tb.size === 0) return false
  const shared = [...ta].filter((t) => tb.has(t)).length
  return shared / Math.min(ta.size, tb.size) >= 0.5 || (REPLY_STEP_RE.test(a) && REPLY_STEP_RE.test(b))
}

function dedupeSteps(steps: string[]): string[] {
  const out: string[] = []
  for (const s of steps) if (s && !out.some((o) => sameStep(o, s))) out.push(s)
  return out
}

export interface WritingLengthTarget {
  /** Stated by the prompt/requirements (true) or a default for the kind of writing (false). */
  explicit: boolean
  /** Plain label: "at least 250 words", "150–250 words". */
  label: string
  words?: { min: number; max: number }
  sentences?: { min: number; max: number }
  paragraphs?: { min: number; max: number }
}

const DEFAULT_WORDS: Record<OpenWritingKind, { min: number; max: number }> = {
  discussion: { min: 150, max: 250 },
  reply: { min: 60, max: 120 },
  journal: { min: 150, max: 300 },
  reflection: { min: 200, max: 300 },
  'short-answer': { min: 50, max: 150 },
  response: { min: 250, max: 400 }
}

function rangeLabel(r: { min: number; max: number }, unit: string): string {
  if (!Number.isFinite(r.max)) return `at least ${r.min} ${unit}`
  if (r.min <= 0) return `at most ${r.max} ${unit}`
  return r.min === r.max ? `about ${r.min} ${unit}` : `${r.min}–${r.max} ${unit}`
}

/** Explicit length from the prompt / format requirements, else a default for the kind of writing. Pure. */
export function writingLengthTarget(task: OpenWritingTask, texts: string[]): WritingLengthTarget {
  for (const raw of texts) {
    for (const sentence of sentencesOf(raw || '')) {
      const words = parseCountRequirement(sentence, 'words?')
      if (words && words.max >= 20) return { explicit: true, words, label: rangeLabel(words, 'words') }
      const sentences = parseCountRequirement(sentence, 'sentences?')
      if (sentences && sentences.max >= 1 && /\b(write|answer|respond|response|post|at\s+least|minimum|use|in)\b/i.test(sentence)) {
        return { explicit: true, sentences, label: rangeLabel(sentences, 'sentences') }
      }
      const paragraphs = parseCountRequirement(sentence, 'paragraphs?')
      if (paragraphs && paragraphs.max >= 1) return { explicit: true, paragraphs, label: rangeLabel(paragraphs, 'paragraphs') }
    }
  }
  const words = DEFAULT_WORDS[task.kind ?? 'discussion']
  return { explicit: false, words, label: rangeLabel(words, 'words') }
}

// ── 1. Plan ─────────────────────────────────────────────────────────────────────────────────────

export interface WritingPlan {
  prompt: string
  spec: SpecPlan | null
  /** Requirement list after moving student-only items to kind "logistics". */
  requirements: SpecRequirement[]
  studentSteps: string[]
  length: WritingLengthTarget
  sources: GroundedSourceText[]
  /** The prompt asks about the whole course ("biggest takeaway from this course"). */
  courseWide?: boolean
}

/** Course sources a post can cite: lectures, slides, readings — not the syllabus, to-do lists or instructions. */
export function citableSources(sources: GroundedSourceText[]): GroundedSourceText[] {
  return sources.filter((s) => !isAdministrativeSource({ title: s.title, sourceKind: s.sourceKind, excerpt: s.text }))
}

/** A spec document for a writing task names the writing (discussion/post/journal…) or is a rubric. */
const WRITING_SPEC_TITLE_RE = /\b(discussions?|forums?|posts?|threads?|journals?|blogs?|reflections?|responses?|rubrics?|participation)\b/i

/**
 * Builds the writing task's requirement list (≤1 Lite call, cached), student steps, length target
 * and the grounded sources it may reference. Never throws.
 */
export async function prepareWritingPlan(
  params: SpecDeps & {
    task: OpenWritingTask
    assignmentTitle: string
    /** Page text captured before the editor was revealed (falls back to the current page). */
    pageText: string
    /** `<course_materials>` block grounding returned for this task ('' if none). */
    groundingBlock: string
    groundedTitles?: string[]
    /** Course material saved for this course (spec-document candidates). */
    snippets: SpecSourceCandidate[]
    cacheDir: string
  }
): Promise<WritingPlan> {
  const { task, assignmentTitle, onLog } = params
  const prompt = extractWritingPrompt(params.pageText)
  const promptLower = prompt.toLowerCase()
  // Only documents about THIS writing (a discussion rubric, posting guidelines) — never a project's
  // guidelines that share the week number.
  const snippets = params.snippets.filter(
    (s) => s.sourceKind === 'rubric' || WRITING_SPEC_TITLE_RE.test(s.title) || (s.title.length >= 8 && promptLower.includes(s.title.toLowerCase()))
  )
  let spec: SpecPlan | null = null
  try {
    spec = await prepareSpecPlan({
      ...params,
      assignmentTitle,
      pageText: prompt,
      snippets,
      groundedTitles: params.groundedTitles,
      cacheDir: params.cacheDir,
      minPageChars: 40
    })
  } catch {
    spec = null
  }
  const requirements = (spec?.requirements ?? []).map((r) =>
    r.kind !== 'logistics' && isWritingStudentStep(r.text) ? { ...r, kind: 'logistics' as const } : r
  )
  const fromModel = requirements
    .filter((r) => r.kind === 'logistics')
    .map((r) => r.text)
    .filter((t) => isWritingStudentStep(t) || !POSTING_MECHANICS_RE.test(t))
  const fromPrompt = extractStudentStepsFromPrompt(prompt)
  // Prompt-derived wording first (short, plain); model items add anything the rules missed
  const studentSteps = dedupeSteps([...fromPrompt, ...fromModel.map((t) => clip(t, 90).replace(/[.!?]+$/, ''))]).slice(0, 4)
  const length = writingLengthTarget(task, [
    ...requirements.filter((r) => r.kind === 'format').map((r) => r.text),
    prompt
  ])
  const sources = parseGroundingBlock(params.groundingBlock)
  const citable = citableSources(sources)
  const courseWide = detectCourseWideScope(`${assignmentTitle}\n${prompt}`).courseWide
  const work = requirements.filter((r) => r.kind !== 'logistics')
  onLog?.(
    'info',
    `[Writing] Plan: ${work.length ? `${work.length} requirement(s) from the prompt` : 'no requirement list'} · length ${length.explicit ? `${length.label} (asked)` : 'set by the writing style'} · ${citable.length} citable course source(s)${sources.length > citable.length ? ` (+${sources.length - citable.length} syllabus/admin page(s) for background)` : ''}${courseWide ? ' · whole-course prompt' : ''}${studentSteps.length ? ` · student steps: ${studentSteps.join('; ')}` : ''}`
  )
  return { prompt, spec, requirements, studentSteps, length, sources, courseWide }
}

// ── 2. Steer ────────────────────────────────────────────────────────────────────────────────────

/** `<writing_requirements>` solver-context block: checklist, length target, specificity, student steps. */
export function buildWritingRequirementsContext(plan: WritingPlan | null, task: OpenWritingTask): string {
  if (!task.isWriting || !plan) return ''
  const work = plan.requirements.filter((r) => r.kind !== 'logistics')
  const lines = ['<writing_requirements>']
  if (work.length > 0) {
    lines.push('The prompt\'s requirements. The post MUST address every item explicitly, using the item\'s own key terms:')
    for (const r of work) lines.push(`${r.id}. [${r.kind}] ${r.text}`)
  }
  // Only a length the prompt states goes here. Otherwise the <writing_style> block (portal/
  // writing-style.ts) owns the target — it knows the student's own past post length — so the model
  // never gets two different word counts.
  if (plan.length.explicit) lines.push(`Length: the prompt asks for ${plan.length.label} — meet it exactly.`)
  // Syllabus / to-do lists / instructions are background, never the reference a post names
  const titles = [...new Set(citableSources(plan.sources).map((s) => s.title))].slice(0, 6)
  if (plan.courseWide && titles.length > 0) {
    lines.push(
      'The prompt is about the whole course: draw on 2–3 different weeks or units from the reference context, naming each one with a concrete detail from it (e.g. "the Week 7 lecture on …"), and connect them — not one week alone, and not the syllabus or to-do lists.'
    )
  }
  if (titles.length > 0) {
    lines.push(
      `Be specific to this course: refer to 1–2 of these course sources the way a student would — by week/unit and topic (e.g. "in the Week 4 lecture on elasticity"), not by repeating a page's full title — and use at least one concrete detail from their text in the reference context (a named concept, model or case as the material puts it, an example, a figure or number). Sources: ${titles.map((t) => `"${clip(t, 70)}"`).join('; ')}.`,
      'Reference only material that appears in the reference context — never invent a reading, page, quote or statistic. Avoid generic statements that could be written without taking this course.'
    )
  } else if (plan.sources.length > 0) {
    lines.push(
      'Only course administration pages were found (syllabus, to-do lists, instructions): name specific topics the course covered (e.g. from the syllabus schedule), never "the syllabus" or "the to-do list" as a source; never invent course readings, lectures or statistics.'
    )
  } else {
    lines.push('No course material was found: answer from the prompt with concrete, personal examples; never invent course readings, lectures or statistics.')
  }
  if (plan.studentSteps.length > 0) {
    lines.push(`Not part of this post (the student does these later — never write them or claim they are done): ${plan.studentSteps.join('; ')}.`)
  }
  lines.push('</writing_requirements>')
  return lines.join('\n')
}

// ── 3. Check ────────────────────────────────────────────────────────────────────────────────────

export interface SpecificityResult {
  /** Mentions at least one grounded source title or a concrete detail of its content. */
  specific: boolean
  /** False when no course source was read (nothing to reference). */
  measurable: boolean
  /** What it references, e.g. `"Week 15 Lecture" (title)`. */
  matched: string[]
  sourcesAvailable: number
  reason: string
}

/** Words in titles that name a kind of material, not its subject. */
const GENERIC_TITLE_WORDS = new Set(
  (
    'lecture lectures slides slide notes note reading readings chapter chapters week weeks module modules unit units lesson ' +
    'lessons pdf docx pptx html title part video videos transcript course class introduction intro overview summary content ' +
    'powerpoint presentation handout file document page discussion post syllabus guide guidelines review recording topic topics ' +
    'activity details web'
  ).split(/\s+/)
)
/** The same words as key-term stems (keyTerms stems "lecture" → "lectur"). */
const GENERIC_TITLE_STEMS = keyTerms([...GENERIC_TITLE_WORDS].join(' '))
/** Words a post uses when it refers to a piece of course material. */
const MATERIAL_WORD_RE =
  /\b(lectures?|readings?|chapters?|articles?|slides?|videos?|modules?|weeks?|units?|lessons?|textbook|text|case\s+stud(?:y|ies)|authors?|papers?|podcasts?|films?|documentar(?:y|ies)|presentations?|notes|handouts?|guest\s+speakers?)\b/i
const UNIT_RE = /\b(week|module|unit|chapter|ch|lesson|lecture|topic|session|reading|case|figure|table)\.?\s*#?\s*(\d{1,3})\b/gi
const MONTH_OR_DAY_RE = /^(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|monday|tuesday|wednesday|thursday|friday|saturday|sunday)$/i
const PHRASE_FILLER = new Set(['of', 'and', 'the', 'for', 'in', 'on', 'de', 'la', '&'])
const LEADING_ARTICLE_RE = /^(?:the|a|an|this|that|in|on|at|for|from|by|with|as|our|my)\s+/i

function unitKey(word: string, num: string): string {
  const w = word.toLowerCase().replace(/\.$/, '')
  return `${w === 'ch' ? 'chapter' : w} ${Number(num)}`
}

function unitsIn(text: string): Set<string> {
  const out = new Set<string>()
  for (const m of text.matchAll(UNIT_RE)) out.add(unitKey(m[1], m[2]))
  return out
}

/** Capitalized multi-word names in a source ("Doxey's Irridex", "Hawaii Tourism Authority"). */
function properPhrases(text: string): string[] {
  const out = new Set<string>()
  const re = /[A-Z][A-Za-z'’.-]*[a-z][A-Za-z'’-]*(?:\s+(?:(?:of|and|the|for|in|on|de|la|&)\s+)?[A-Z][A-Za-z'’-]*[a-z0-9][A-Za-z0-9'’-]*){1,4}/g
  for (const m of text.slice(0, 40_000).matchAll(re)) {
    let p = m[0].replace(LEADING_ARTICLE_RE, '').replace(/[.'’-]+$/, '').trim()
    const words = p.split(/\s+/)
    if (words.length < 2) continue
    while (words.length && PHRASE_FILLER.has(words[words.length - 1].toLowerCase())) words.pop()
    p = words.join(' ')
    const content = words.filter((w) => !PHRASE_FILLER.has(w.toLowerCase()))
    if (content.length < 2 || p.length < 8) continue
    if (content.every((w) => GENERIC_TITLE_WORDS.has(w.toLowerCase()) || MONTH_OR_DAY_RE.test(w))) continue
    out.add(p)
  }
  return [...out]
}

/** Numbers that are facts (decimals, %, $, ≥3 digits) — not years, not small counts. */
function factNumbers(text: string): string[] {
  const out = new Set<string>()
  for (const m of text.slice(0, 40_000).matchAll(/(\$)?\b(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)(\s*%|\s*percent\b)?/g)) {
    const core = m[2].replace(/,/g, '')
    const isYear = /^(?:19|20)\d{2}$/.test(core)
    const strong = Boolean(m[1] || m[3]) || core.includes('.') || core.replace('.', '').length >= 3
    if (!strong || isYear || /^0+(?:\.0+)?$/.test(core)) continue
    out.add(core)
  }
  return [...out]
}

function postNumbers(text: string): Set<string> {
  return new Set([...text.matchAll(/\b(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)/g)].map((m) => m[1].replace(/,/g, '')))
}

function normalizeSpace(s: string): string {
  return s.replace(/[’]/g, "'").replace(/\s+/g, ' ')
}

/**
 * Deterministic specificity check: does the written text name a grounded source (its title or its
 * numbered unit, e.g. "Week 15") or a concrete detail of that source's text (a proper-noun phrase or
 * a figure) that the prompt itself does not already contain? Zero API calls. Pure.
 */
export function checkWritingSpecificity(params: {
  text: string
  sources: GroundedSourceText[]
  promptText?: string
  assignmentTitle?: string
  course?: string
}): SpecificityResult {
  const read = params.sources.filter((s) => s.title.trim())
  // Naming the syllabus or a to-do list is not specificity: only lectures/slides/readings count
  const sources = citableSources(read)
  const n = sources.length
  if (n === 0) {
    return {
      specific: false,
      measurable: false,
      matched: [],
      sourcesAvailable: 0,
      reason:
        read.length > 0
          ? `only course admin pages were read (${read.length}: syllabus/to-do/instructions) — no lecture or reading to reference`
          : 'no course material was read to reference'
    }
  }
  const written = normalizeSpace(params.text || '')
  const writtenLower = written.toLowerCase()
  const writtenSentences = sentencesOf(written)
  const writtenNums = postNumbers(written)
  const writtenUnits = unitsIn(written)
  const known = normalizeSpace(`${params.promptText || ''}\n${params.assignmentTitle || ''}\n${params.course || ''}`).toLowerCase()
  const knownTerms = keyTerms(known)
  const knownNums = postNumbers(known)
  // The assignment's own unit ("Week 16" discussion) counts only next to a material word
  // ("the Week 16 lecture"), never alone ("in this Week 16 discussion").
  const ownUnits = unitsIn(`${params.assignmentTitle || ''}\n${params.promptText || ''}`)
  const unitReferenced = (u: string): boolean => {
    if (!writtenUnits.has(u)) return false
    if (!ownUnits.has(u)) return true
    return writtenSentences.some((s) => unitsIn(s).has(u) && MATERIAL_WORD_RE.test(s.replace(UNIT_RE, ' ')))
  }
  const matched: string[] = []
  // Each source is credited once (live run 12: "Week 1: Introduction" filled both shown slots as
  // "(week 1)" and "(title)", hiding the Week 7 and Week 13 references)
  const creditedSources = new Set<string>()
  const add = (label: string, source?: string): void => {
    if (source && creditedSources.has(source)) return
    if (!matched.includes(label) && matched.length < 4) {
      matched.push(label)
      if (source) creditedSources.add(source)
    }
  }

  const titled = sources.map((src) => {
    const title = src.title.replace(/\.(pdf|docx?|pptx?|html?|txt)$/i, '').trim()
    return { src, title, short: clip(title, 50) }
  })
  const creditedUnits = new Set<string>()
  // Titles first (all sources), so a reference is credited to the material it names
  for (const { title, short } of titled) {
    // 1. The source's numbered unit ("Week 15", "Chapter 4")
    for (const u of unitsIn(title)) {
      if (unitReferenced(u)) {
        add(`"${short}" (${u})`, short)
        creditedUnits.add(u)
      }
    }
    // 2. The title itself, or its distinctive words (not words the prompt already uses)
    const cleanTitle = normalizeSpace(title).toLowerCase()
    if (cleanTitle.length >= 10 && writtenLower.includes(cleanTitle) && !known.includes(cleanTitle)) add(`"${short}" (title)`, short)
    // ...only where the post refers to material ("in the lecture on coral bleaching"): the topic words
    // alone ("coral bleaching is bad") are the generic concept, not a reference.
    const distinct = [...keyTerms(title)].filter((t) => !GENERIC_TITLE_STEMS.has(t) && !/^\d+$/.test(t) && !knownTerms.has(t) && t.length >= 4)
    if (distinct.length > 0) {
      const need = Math.min(2, distinct.length)
      const referred = writtenSentences.some(
        (s) => MATERIAL_WORD_RE.test(s) && [...keyTerms(s)].filter((t) => distinct.includes(t)).length >= need
      )
      if (referred) add(`"${short}" (title)`, short)
    }
  }
  for (const { src, short } of titled) {
    // 3. Concrete content: numbered units named inside the material, proper-noun phrases, figures
    for (const u of unitsIn(src.text.slice(0, 40_000))) {
      if (!creditedUnits.has(u) && unitReferenced(u)) {
        add(`${u} from "${short}"`)
        creditedUnits.add(u)
      }
    }
    for (const p of properPhrases(src.text)) {
      const norm = normalizeSpace(p)
      // Case-sensitive: a named case/model keeps its capitals; a topic heading written in lower case
      // ("market structures") is a generic concept, not a reference.
      if (written.includes(norm) && !known.includes(norm.toLowerCase())) add(`"${clip(norm, 40)}" from "${short}"`)
    }
    for (const num of factNumbers(src.text)) {
      if (writtenNums.has(num) && !knownNums.has(num)) add(`${num} from "${short}"`)
    }
  }
  const specific = matched.length > 0
  return {
    specific,
    measurable: true,
    matched,
    sourcesAvailable: n,
    reason: specific
      ? `references ${matched.slice(0, 3).join(', ')}`
      : `generic — names no reading, lecture or detail from the ${n} course source${n === 1 ? '' : 's'} it read`
  }
}

/** Subject and body out of the filled editor values (the body is the longest; a short one-liner is the subject). Pure. */
export function splitWrittenPost(values: Array<{ label: string; value: string }>): { subject: string; body: string } {
  const texts = values.map((v) => ({ label: v.label || '', value: String(v.value || '').trim() })).filter((v) => v.value)
  if (texts.length === 0) return { subject: '', body: '' }
  const body = texts.reduce((a, b) => (b.value.length > a.value.length ? b : a))
  const subject = texts.find((t) => t !== body && (/\b(subject|title|heading)\b/i.test(t.label) || (t.value.length <= 150 && !t.value.includes('\n'))))
  const rest = texts.filter((t) => t !== body && t !== subject).map((t) => t.value)
  return { subject: subject?.value ?? '', body: [body.value, ...rest].join('\n\n') }
}

/**
 * A subject the editor already holds (typed by the student or kept from an earlier draft) — the app
 * leaves it and only writes the body, so the title requirement is decided by it. Pure.
 */
export function existingSubjectFrom(
  controls: Array<{ kind: string; label?: string; placeholder?: string; value?: string }> | undefined
): string {
  for (const c of controls ?? []) {
    const v = String(c.value || '').trim()
    if (c.kind !== 'text' || !v || v.length > 150 || v.includes('\n')) continue
    if (/\b(subject|title|heading)\b/i.test(`${c.label || ''} ${c.placeholder || ''}`)) return v
  }
  return ''
}

/** The post as a blueprint for spec-coverage: subject = title, one section per paragraph. Pure. */
export function writtenPostBlueprint(subject: string, body: string, task: OpenWritingTask): DeliverableBlueprint {
  const paragraphs = body
    .split(/\n\s*\n|\n(?=\S)/)
    .map((p) => p.trim())
    .filter(Boolean)
  return {
    title: subject.trim(),
    subtitle: task.kind ? task.kind.replace('-', ' ') : 'written response',
    kind: 'paper',
    slides: [],
    sections: paragraphs.map((p, i) => ({ heading: `Paragraph ${i + 1}`, paragraphs: [p] })),
    citations: [],
    humanStepsRemaining: []
  }
}

/** "Make up a title for your post": decided by whether a subject was written. */
const TITLE_REQ_RE = /\b(title|subject(?:\s+line)?|heading)\b/i
const TITLE_REQ_VERB_RE = /\b(make\s+up|give|create|add|include|write|choose|use|provide)\b|^\s*(?:a\s+)?(?:descriptive\s+|short\s+|clear\s+)?(?:title|subject)/i

function wordCount(text: string): number {
  return (text.match(/\S+/g) || []).length
}

export interface WritingCheckResult {
  coverage: CoverageSummary | null
  report: CoverageReport | null
  specificity: SpecificityResult
  words: number
  /** Against the explicit target (undefined when no explicit word target). */
  lengthOk?: boolean
  studentSteps: string[]
  /** Appended to the item note. */
  notePhrase: string
  /** The note's findings besides coverage, one sentence each (kept with the task's result). */
  checkNotes: string[]
  /** Steps for a saved draft (coverage line + student steps). */
  humanSteps: string[]
  log: Array<{ level: 'info' | 'warn'; text: string }>
  /** `writing_check` flight event payload. */
  event: Record<string, unknown>
}

/**
 * Checks the written post: requirement coverage (deterministic, then ≤1 Lite judge call for
 * undecided items) + specificity + length. Never throws (except on cancel → null).
 */
export async function checkWrittenPost(
  params: SpecDeps & {
    plan: WritingPlan | null
    task: OpenWritingTask
    subject: string
    body: string
    assignmentTitle: string
    course?: string
  }
): Promise<WritingCheckResult | null> {
  const { plan, task, subject, body, signal } = params
  if (signal.aborted || !body.trim()) return null
  const log: WritingCheckResult['log'] = []
  const work = (plan?.requirements ?? []).filter((r) => r.kind !== 'logistics')

  // Coverage — a "give your post a title" item is decided by the subject box; the rest by spec-coverage
  let coverage: CoverageSummary | null = null
  let report: CoverageReport | null = null
  if (work.length > 0) {
    const titleReqs = work.filter((r) => TITLE_REQ_RE.test(r.text) && TITLE_REQ_VERB_RE.test(r.text) && wordCount(r.text) <= 16)
    const rest = (plan?.requirements ?? []).filter((r) => !titleReqs.includes(r))
    const titleMissing = subject.trim() ? [] : titleReqs.map((r) => r.text)
    try {
      if (rest.some((r) => r.kind !== 'logistics')) {
        report = await checkSpecCoverage({
          ...params,
          requirements: rest,
          blueprint: writtenPostBlueprint(subject, body, task),
          specSources: plan?.spec?.selection.sources.map((s) => s.title) ?? []
        })
      }
    } catch (err) {
      if (signal.aborted) return null
      log.push({ level: 'warn', text: `[Coverage] Requirement check failed (${err instanceof Error ? err.message.slice(0, 140) : String(err).slice(0, 140)})` })
    }
    if (report || rest.every((r) => r.kind === 'logistics')) {
      const covered = (report?.covered ?? 0) + titleReqs.length - titleMissing.length
      const total = (report?.total ?? 0) + titleReqs.length
      coverage = { covered, total, missing: [...titleMissing, ...(report?.summary.missing ?? [])] }
      const missingText = coverage.missing.length ? ` — missing: ${coverage.missing.join('; ').slice(0, 300)}` : ''
      log.push({
        level: coverage.missing.length ? 'warn' : 'info',
        text: `[Coverage] covers ${coverage.covered}/${coverage.total}${missingText}${report?.judgeUsed ? '' : ' (word-match check)'}`
      })
    }
  } else {
    log.push({ level: 'info', text: '[Coverage] No requirement list for this prompt — coverage not measured' })
  }

  const specificity = checkWritingSpecificity({
    text: `${subject}\n${body}`,
    sources: plan?.sources ?? [],
    promptText: plan?.prompt,
    assignmentTitle: params.assignmentTitle,
    course: params.course
  })
  log.push({ level: specificity.specific || !specificity.measurable ? 'info' : 'warn', text: `[Writing] Specificity: ${specificity.reason}` })

  const words = wordCount(body)
  const target = plan?.length
  let lengthOk: boolean | undefined
  if (target?.words) {
    const ok = words >= target.words.min * (target.explicit ? 0.9 : 0.6) && words <= target.words.max * (target.explicit ? 1.1 : 1.6)
    if (target.explicit) lengthOk = ok
    log.push({ level: ok ? 'info' : 'warn', text: `[Writing] Length: ${words} words (target ${target.label}${target.explicit ? ', asked' : ''})` })
  } else if (target) {
    log.push({ level: 'info', text: `[Writing] Length: ${words} words (asked ${target.label})` })
  }

  const studentSteps = plan?.studentSteps ?? []
  const phrases: string[] = []
  if (coverage && coverage.total > 0) {
    const gap = coverage.missing.length
    phrases.push(
      gap === 0
        ? `Covers ${coverage.covered}/${coverage.total} of the prompt's requirements.`
        : `Covers ${coverage.covered}/${coverage.total} of the prompt's requirements — missing: ${clip(coverage.missing[0], 60)}${gap > 1 ? ` (+${gap - 1} more)` : ''}.`
    )
  }
  const checkNotes: string[] = []
  if (specificity.measurable && !specificity.specific) checkNotes.push('Generic — add a specific reading or lecture before posting.')
  if (lengthOk === false) checkNotes.push(`Length ${words} words (asked ${target?.label}).`)
  if (studentSteps.length) checkNotes.push(`Still for you: ${studentSteps.join('; ')}.`)
  phrases.push(...checkNotes)

  const humanSteps: string[] = []
  if (coverage && coverage.total > 0) {
    humanSteps.push(
      coverage.missing.length === 0
        ? `Covers ${coverage.covered}/${coverage.total} of the prompt's requirements.`
        : `Covers ${coverage.covered}/${coverage.total} of the prompt's requirements — add: ${coverage.missing.slice(0, 3).map((m) => clip(m, 80)).join('; ')}.`
    )
  }
  if (specificity.measurable && !specificity.specific) humanSteps.push('Name a specific reading, lecture or example from the course before you post.')
  for (const s of studentSteps) humanSteps.push(`Still for you: ${s}.`)

  return {
    coverage,
    report,
    specificity,
    words,
    lengthOk,
    studentSteps,
    notePhrase: phrases.join(' '),
    checkNotes,
    humanSteps,
    log,
    event: {
      specific: specificity.specific,
      measurable: specificity.measurable,
      matched: specificity.matched,
      sourcesAvailable: specificity.sourcesAvailable,
      reason: specificity.reason,
      words,
      length: target?.label ?? null,
      explicitLength: target?.explicit ?? false,
      lengthOk: lengthOk ?? null,
      studentSteps,
      judgeUsed: report?.judgeUsed ?? false
    }
  }
}
