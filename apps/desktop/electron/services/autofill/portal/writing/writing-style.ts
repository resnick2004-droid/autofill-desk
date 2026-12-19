/**
 * Writing-style templates per kind of open writing (discussion post, reply to a classmate,
 * reflection, journal entry, short answer), combined with the student's own voice.
 *
 * One composable entry point, buildWritingStyleBlock(task, voiceProfile, opts), returns a prompt
 * block with:
 *   - <writing_style>: structure, length (the prompt's own requirement wins; else the length of the
 *     student's past posts in this course; else the kind's default), register, an "anchor" slot (the
 *     specific course item the post should be built around), and peer-reply etiquette for replies;
 *   - <writing_voice>: the voice block (voice-engine.ts) built from the Voice-tab samples plus the
 *     samples learned from the student's own past posts (portal/writing/voice-learning.ts), this course's
 *     first, with exemplar retrieval by register.
 *
 * Personalization and quality only: sound like this student and follow a good structure. Pure (no
 * I/O); the caller passes the profile and the prompt.
 */
import type { WritingVoiceProfile, WritingVoiceRegister, WritingVoiceSample } from '@copilot/shared'
import { buildWritingVoiceBlock, computeVoiceMetrics, countWords } from '../../voice-engine'
import { STUDENT_NOTES_SOURCE_KIND } from '../course/course-source'
import { buildBaselineHumanVoiceBlock } from './baseline-voice'
import type { OpenWritingKind, OpenWritingTask } from './open-writing'
import { courseVoiceKey } from './voice-learning'

export interface WritingTemplate {
  kind: OpenWritingKind
  noun: string
  register: WritingVoiceRegister
  /** Default length in words when neither the prompt nor past posts say otherwise */
  defaultWords: [number, number]
  structure: string[]
  etiquette?: string[]
}

export const WRITING_TEMPLATES: Record<OpenWritingKind, WritingTemplate> = {
  discussion: {
    kind: 'discussion',
    noun: 'discussion post',
    register: 'discussion',
    defaultWords: [150, 250],
    structure: [
      'Open with your direct answer or position on the question in the first one or two sentences. Do not restate the prompt or warm up.',
      'Support it with one specific example: the course item from the Anchor line, or a concrete case you know (a named place, business, product, person or number).',
      'Explain the why in your own words and connect the example back to the course idea (use the course term for it).',
      'Close with one short sentence: what it means to you, or a genuine question for classmates. Do not summarize what you already said.'
    ]
  },
  reply: {
    kind: 'reply',
    noun: 'reply to a classmate',
    register: 'discussion',
    defaultWords: [75, 150],
    structure: [
      "Address the classmate by first name when it is shown on the page.",
      'Respond to one specific point from their post, paraphrased in a few words so they know which.',
      'Add one thing of your own: a connection to the course material, an example, a respectful counterpoint with a reason, or a question that moves the discussion forward.',
      'One or two short paragraphs, conversational.'
    ],
    etiquette: [
      'Be respectful: disagree with the idea, never the person.',
      'Do not just praise ("Great post!") or repeat what they wrote.',
      'Do not grade or correct them like a teacher.'
    ]
  },
  reflection: {
    kind: 'reflection',
    noun: 'reflection',
    register: 'discussion',
    defaultWords: [150, 300],
    structure: [
      'Start from a specific moment, reading, lecture or task from the course and name it, not from a general statement.',
      'Say what you noticed or learned, in concrete terms.',
      'Say honestly how your thinking or approach changed (or did not) and why: give the before and after in specifics.',
      "End with what you will do or watch for next."
    ]
  },
  journal: {
    kind: 'journal',
    noun: 'journal entry',
    register: 'casual',
    defaultWords: [100, 250],
    structure: [
      'Write it as a personal entry in first person, plain and direct.',
      'Cover what the prompt asks with specific details: what happened, what you read or did, what you thought.',
      "Include one concrete connection to this week's course material."
    ]
  },
  'short-answer': {
    kind: 'short-answer',
    noun: 'short written answer',
    register: 'academic',
    defaultWords: [40, 120],
    structure: [
      'Answer the question in the first sentence.',
      'Back it with one to three sentences: the reason, the course term, or a concrete example.',
      'No introduction and no conclusion; stop when the question is answered.'
    ]
  },
  response: {
    kind: 'response',
    noun: 'written response',
    register: 'academic',
    defaultWords: [250, 400],
    structure: [
      'Answer every part the instructions ask, in the order they ask it; open with your direct answer, not a restatement of the prompt.',
      'Give each part its own paragraph, with a specific example or a named course reading or lecture behind it.',
      'Explain the why in your own words, using the course terms where they fit.',
      'Close with one or two sentences that tie the parts together; do not repeat what you already said.'
    ]
  }
}

const COMMON_RULES = [
  'Be specific: every paragraph carries at least one concrete detail (a name, number, place, course term or example). Leave out stock lines that would fit any topic (for example "completely shifted how I view…", "quality over quantity", "in today\'s world", "plays a crucial role").',
  'Write like a student talking to classmates and the instructor: clear, plain wording, first person where natural, at the level of the student\'s own samples below.'
]

export interface LengthRequirement {
  min: number
  max: number
  /** The requirement as worded in the prompt (paragraph/sentence counts included) */
  text: string
}

const NUM_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6 }
const num = (s: string | undefined): number => (s ? (NUM_WORDS[s.toLowerCase()] ?? Number(s)) : NaN)

/** The length the prompt asks for (words; paragraph/sentence counts as text), or null. Pure. */
export function parseLengthRequirement(prompt: string): LengthRequirement | null {
  const t = String(prompt || '').replace(/\s+/g, ' ')
  let m = t.match(/\b(\d{2,4})\s*(?:-|–|—|to)\s*(\d{2,4})\s*words?\b/i)
  if (m) return { min: +m[1], max: +m[2], text: m[0] }
  m = t.match(/\b(?:at\s+least|a\s+minimum\s+of|minimum\s+of|minimum|no\s+(?:fewer|less)\s+than)\s+(\d{2,4})\s*words?\b/i) ||
    t.match(/\b(\d{2,4})\s*words?\s*(?:minimum|min\b|or\s+more|or\s+longer)/i)
  if (m) return { min: +m[1], max: Math.round(+m[1] * 1.5), text: m[0] }
  m = t.match(/\b(?:no\s+more\s+than|a\s+maximum\s+of|maximum\s+of|at\s+most|up\s+to|under|max\.?)\s+(\d{2,4})\s*words?\b/i)
  if (m) return { min: Math.round(+m[1] * 0.6), max: +m[1], text: m[0] }
  m = t.match(/\b(?:about|around|approximately|roughly|~)\s*(\d{2,4})\s*words?\b/i)
  if (m) return { min: Math.round(+m[1] * 0.85), max: Math.round(+m[1] * 1.15), text: m[0] }
  m = t.match(/\b(\d|one|two|three|four|five|six)(?:\s*(?:-|–|to|or)\s*(\d|two|three|four|five|six))?\s+(?:full\s+|short\s+|well[-\s]developed\s+|complete\s+)?(paragraphs?|sentences?)\b/i)
  if (m) {
    const a = num(m[1])
    const b = Number.isFinite(num(m[2])) ? num(m[2]) : a
    const per = /^p/i.test(m[3]) ? [70, 110] : [15, 22]
    if (Number.isFinite(a) && a > 0) return { min: a * per[0], max: b * per[1], text: m[0] }
  }
  return null
}

const NUMBERED_CUE_RE = /\b(?:week|module|unit|lesson|chapter|ch\.|topic|lecture|reading)\s*#?\s*\d{1,2}[a-z]?\b/gi

/** Course items named in a grounding block ("[Source 1 | reading] Title") plus numbered cues in the prompt. Pure. */
export function anchorsFromContext(groundingBlock: string, promptText = ''): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  const add = (s: string): void => {
    const v = s.replace(/\s+/g, ' ').trim().slice(0, 100)
    const k = v.toLowerCase()
    if (v.length >= 3 && !seen.has(k)) {
      seen.add(k)
      out.push(v)
    }
  }
  for (const m of String(groundingBlock || '').matchAll(/^\[Source \d+ \| ([^\]]+)\] (.+)$/gm)) {
    // The student's own study notes are not a course item to build a post around and name
    if (m[1].trim() === STUDENT_NOTES_SOURCE_KIND) continue
    add(`${m[2]} (${m[1].trim()})`)
  }
  for (const m of String(promptText || '').slice(0, 6000).matchAll(NUMBERED_CUE_RE)) add(m[0].replace(/\b\w/, (c) => c.toUpperCase()))
  return out.slice(0, 4)
}

function median(xs: number[]): number {
  if (!xs.length) return 0
  const s = [...xs].sort((a, b) => a - b)
  const mid = Math.floor(s.length / 2)
  return s.length % 2 ? s[mid] : Math.round((s[mid - 1] + s[mid]) / 2)
}

export interface TaskVoice {
  /** Voice-tab samples + learned posts for this task (null = no voice to apply) */
  profile: WritingVoiceProfile | null
  manual: number
  courseLearned: number
  otherLearned: number
}

/**
 * The voice to write this task in: Voice-tab samples plus the posts learned from this course
 * (other courses' posts only when this course has fewer than 2). Pure.
 */
export function voiceProfileForTask(profile: WritingVoiceProfile | null | undefined, course: string): TaskVoice {
  if (!profile || profile.strength === 'off') return { profile: null, manual: 0, courseLearned: 0, otherLearned: 0 }
  const manual = profile.samples.filter((s) => s.source !== 'portal')
  const learning = profile.learning
  const learned = learning && learning.enabled ? learning.samples : []
  const key = courseVoiceKey(course)
  const mine = learned.filter((s) => key && courseVoiceKey(s.course || '') === key)
  const others = mine.length < 2 ? learned.filter((s) => !mine.includes(s)).slice(0, 4) : []
  const pool: WritingVoiceSample[] = [...manual, ...mine, ...others]
  if (!pool.length) return { profile: null, manual: 0, courseLearned: 0, otherLearned: 0 }
  return {
    profile: { ...profile, samples: pool, metrics: computeVoiceMetrics(pool) },
    manual: manual.length,
    courseLearned: mine.length,
    otherLearned: others.length
  }
}

export interface WritingStyleOptions {
  course?: string
  /** The writing prompt as shown on the page */
  promptText?: string
  /** Checklist title of the task */
  title?: string
  /** Reference context given to the solver (course materials block) — anchors are read from it */
  groundingBlock?: string
  /** Extra course items to anchor in */
  anchors?: string[]
}

export interface WritingStyleResult {
  block: string
  kind: OpenWritingKind
  length: { min: number; max: number; source: 'prompt' | 'past-posts' | 'default' }
  anchors: string[]
  voice: { manual: number; courseLearned: number; otherLearned: number; exemplars: number }
  /** One plain line for the log ("discussion post · 150–250 words (default) · voice from 3 past posts in this course") */
  summary: string
}

/** Template + voice for one open-writing task. Returns an empty block for non-writing tasks. Pure. */
export function buildWritingStyleBlock(
  task: OpenWritingTask,
  voiceProfile: WritingVoiceProfile | null | undefined,
  opts: WritingStyleOptions = {}
): WritingStyleResult {
  const kind: OpenWritingKind = task.kind ?? 'discussion'
  const tpl = WRITING_TEMPLATES[kind]
  const empty: WritingStyleResult = {
    block: '',
    kind,
    length: { min: tpl.defaultWords[0], max: tpl.defaultWords[1], source: 'default' },
    anchors: [],
    voice: { manual: 0, courseLearned: 0, otherLearned: 0, exemplars: 0 },
    summary: ''
  }
  if (!task.isWriting) return empty
  const prompt = String(opts.promptText || '').replace(/\[\[[A-Z]+ id="[^"]*"[^\]]*\]\]/g, ' ')
  const voice = voiceProfileForTask(voiceProfile, opts.course || '')

  // Length: the prompt's own requirement > the student's past posts in this course > default
  const stated = parseLengthRequirement(prompt)
  const pastWords = (voice.profile?.samples ?? [])
    .filter((s) => s.source === 'portal' && courseVoiceKey(s.course || '') === courseVoiceKey(opts.course || ''))
    .filter((s) => (kind === 'reply') === Boolean(s.isReply))
    .map((s) => s.wordCount || countWords(s.response))
  let length: WritingStyleResult['length']
  let lengthLine: string
  if (stated) {
    length = { min: stated.min, max: stated.max, source: 'prompt' }
    lengthLine = `Length: the prompt asks for "${stated.text}" — meet it (about ${stated.min}–${stated.max} words).`
  } else if (pastWords.length >= 2) {
    const med = median(pastWords)
    length = { min: Math.max(40, Math.round(med * 0.8)), max: Math.max(60, Math.round(med * 1.2)), source: 'past-posts' }
    lengthLine = `Length: about ${length.min}–${length.max} words, the length of this student's own past posts in this course.`
  } else {
    length = { min: tpl.defaultWords[0], max: tpl.defaultWords[1], source: 'default' }
    lengthLine = `Length: about ${length.min}–${length.max} words (no length was stated).`
  }

  const anchors = [...(opts.anchors ?? []), ...anchorsFromContext(opts.groundingBlock || '', `${opts.title || ''}\n${prompt}`)]
    .filter((a, i, arr) => a && arr.findIndex((b) => b.toLowerCase() === a.toLowerCase()) === i)
    .slice(0, 4)
  const anchorLine = anchors.length
    ? `Anchor: build the main point around one specific course item and name it in the text — ${anchors.join('; ')}. Use one concrete detail from it (an example, figure, term or case), not a summary of it.`
    : 'Anchor: build the main point around one specific course item named in the prompt or the reference context (a week, reading, lecture or case) and name it. If no course material is available, use one concrete real-world example instead of general statements. Never invent a reading, author, quote or statistic.'

  const lines = [
    `<writing_style kind="${kind}">`,
    `Kind: ${tpl.noun}. Register: ${tpl.register}.`,
    'Structure:',
    ...tpl.structure.map((s, i) => `${i + 1}. ${s}`),
    lengthLine,
    anchorLine,
    ...(tpl.etiquette?.length ? ['Peer-reply etiquette:', ...tpl.etiquette.map((e) => `- ${e}`)] : []),
    ...COMMON_RULES.map((r) => `- ${r}`),
    '</writing_style>'
  ]

  let exemplars = 0
  let addedExplicitVoice = false
  if (voice.profile) {
    const { block, usedSamples } = buildWritingVoiceBlock(voice.profile, `${tpl.noun} ${opts.title || ''} ${prompt.slice(0, 1500)}`)
    if (block) {
      addedExplicitVoice = true
      exemplars = usedSamples.length
      const learnedNote =
        voice.courseLearned + voice.otherLearned > 0
          ? `VOICE SOURCE: ${voice.courseLearned + voice.otherLearned} of the samples are this student's own past discussion posts${voice.courseLearned ? ' in this course' : ''}${voice.manual ? `, ${voice.manual} were written in the Voice tab` : ''}. Match how they write (sentence length, word choice, how they open and connect ideas, punctuation habits); never copy their sentences, facts or topics.`
          : ''
      lines.push(learnedNote ? block.replace('</writing_voice>', `${learnedNote}\n</writing_voice>`) : block)
    }
  }
  if (!addedExplicitVoice && voice.profile?.strength !== 'off') {
    lines.push(
      buildBaselineHumanVoiceBlock({
        register: kind === 'discussion' || kind === 'reply' ? 'discussion' : 'academic',
        seed: voice.profile?.baselineSeed,
        avoidWords: voice.profile?.avoidWords,
        customNotes: voice.profile?.customNotes,
        preferences: voice.profile?.preferences,
        learnedBiases: voice.profile?.learnedBiases
      })
    )
  }

  const voiceText =
    voice.courseLearned > 0
      ? `voice from ${voice.courseLearned} past post${voice.courseLearned === 1 ? '' : 's'} in this course${voice.manual ? ` + ${voice.manual} Voice-tab sample(s)` : ''}`
      : voice.otherLearned > 0
        ? `voice from ${voice.otherLearned} past post(s) in other courses${voice.manual ? ` + ${voice.manual} Voice-tab sample(s)` : ''}`
        : voice.manual > 0
          ? `voice from ${voice.manual} Voice-tab sample(s)`
          : 'no voice samples yet'
  return {
    block: lines.join('\n'),
    kind,
    length,
    anchors,
    voice: { manual: voice.manual, courseLearned: voice.courseLearned, otherLearned: voice.otherLearned, exemplars },
    summary: `${tpl.noun} · ${length.min}–${length.max} words (${length.source === 'prompt' ? 'as the prompt asks' : length.source === 'past-posts' ? 'like your past posts' : 'default'}) · ${anchors.length ? `anchored in ${anchors.length} course item(s)` : 'no course item to anchor yet'} · ${voiceText}`
  }
}
