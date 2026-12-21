/**
 * Real-AI replay of one saved assignment (`npm run eval -- --real-ai --case <id>`).
 *
 * The saved page and course snapshot are replayed offline exactly as in a normal eval run, but the
 * `answer` call goes to the real writer model on the owner's own free-tier key instead of the fixed
 * stand-in, and the same assignment text is sent once more as a copy-paste baseline.
 *
 * Every real request goes through a `RealWriter`, which keeps a per-case ledger on disk (never in the
 * repo): each finished answer is saved under its request hash the moment it arrives, so a run that
 * stops at the free tier's daily limit loses nothing, and the next day's run is served those answers
 * from the ledger and only asks the model for what is still missing.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { LlmJsonRequest, LlmJsonResponse } from '../llm-router'
import { isDailyQuotaError, nextPacificMidnightMs } from '../rate-limit'
import { scoreSpeed } from '../quality/scorecard'
import { requestHash } from './llm-tap'

/** `answer`: the app's writer call. `baseline`: the pasted assignment. `baseline-strong`: the same on the strongest free model. `baseline-fair`: the paste plus the assignment's own instruction and rubric documents; `baseline-fair-strong`: that on the strongest free model. */
export type RealCallKind = 'answer' | 'baseline' | 'baseline-strong' | 'baseline-fair' | 'baseline-fair-strong'

/**
 * The app draws a different baseline voice and student angle on every run, on purpose (so posts do
 * not repeat). They change the prompt's words but not what the task is, and a resume keyed on them
 * would never find yesterday's answer. They are left out of the ledger key.
 */
export function replayStablePrompt(prompt: string): string {
  return prompt
    .replace(/<human_baseline_voice\b[^>]*>[\s\S]*?<\/human_baseline_voice>/g, '<human_baseline_voice/>')
    .replace(/<student_angle\b[^>]*>[\s\S]*?<\/student_angle>/g, '<student_angle/>')
}

export interface LedgerEntry {
  kind: RealCallKind
  responseText: string
  model: string
  /** How long the model took, so a resumed run still reports the whole time to ready. */
  ms: number
  /** Quota day (US Pacific, the day the free tier counts) the request was made on. */
  day: string
}

export interface RealLedger {
  version: 1
  caseId: string
  entries: Record<string, LedgerEntry>
  /** Requests made per quota day (a failed request counts: the free tier counts it too). */
  requestsByDay: Record<string, number>
  /** Set when the free tier's daily limit answered: no request is made before this time (epoch ms). */
  blockedUntil?: number
}

/** The free tier's daily limit stopped the run; finished answers are kept for the next day. */
export class DailyLimitReached extends Error {
  readonly resetAt: number
  constructor(resetAt: number) {
    super(`the free tier's daily limit is used up; finished answers are kept, run again after ${new Date(resetAt).toISOString()}`)
    this.name = 'DailyLimitReached'
    this.resetAt = resetAt
  }
}

/**
 * In-house mode: a request with no saved answer is written out for a person or agent to answer, and
 * the run stops there. The pending request's hash names its files in the handoff folder.
 */
export class HandoffPending extends Error {
  readonly hash: string
  constructor(hash: string) {
    super(`waiting for an in-house reply to request ${hash}`)
    this.name = 'HandoffPending'
    this.hash = hash
  }
}

export interface RealWriterStats {
  /** Requests made to the model by this run, by kind. */
  requests: Record<RealCallKind, number>
  /** Answers served from the ledger by this run (no request made). */
  fromLedger: number
  /** Time the ledger's served writer answers took when first made (baselines excluded: pasting is instant for the student). */
  ledgerMs: number
  /** Requests ever made for the case, over every day. */
  requestsAllDays: number
  limitReachedUntil: number | null
}

export interface RealWriterOptions {
  ledgerPath: string
  caseId: string
  /** The real model call (the app's router with the owner's key). */
  call: (req: LlmJsonRequest) => Promise<LlmJsonResponse>
  /**
   * In-house mode (no live model): where requests are written for an agent and replies are read back.
   * `<hash>.request.json` holds the request; `<hash>.reply.txt` is the model's reply text.
   */
  handoffDir?: string
  now?: () => number
  onLog?: (msg: string) => void
}

/** US Pacific calendar day, in the zone the free tier resets in. */
export function quotaDay(nowMs: number): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(nowMs))
}

export function readLedger(path: string, caseId: string): RealLedger {
  if (existsSync(path)) {
    try {
      const l = JSON.parse(readFileSync(path, 'utf8')) as RealLedger
      if (l && l.version === 1 && l.entries && typeof l.entries === 'object') return { ...l, requestsByDay: l.requestsByDay ?? {} }
    } catch {
      // an unreadable ledger would be replaced by an empty one: refuse instead of redoing the paid-for work
      throw new Error('the real-ai ledger exists but cannot be read; move it aside to start over')
    }
  }
  return { version: 1, caseId, entries: {}, requestsByDay: {} }
}

function saveLedger(path: string, ledger: RealLedger): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const tmp = `${path}.tmp`
  writeFileSync(tmp, JSON.stringify(ledger, null, 2), { mode: 0o600 })
  chmodSync(tmp, 0o600)
  renameSync(tmp, path)
}

export interface RealWriter {
  /** The ledger's answer when there is one, else one real request. Throws `DailyLimitReached` at the daily limit. */
  ask(req: LlmJsonRequest, kind: RealCallKind): Promise<LlmJsonResponse>
  stats(): RealWriterStats
  ledger(): RealLedger
}

export function createRealWriter(opts: RealWriterOptions): RealWriter {
  const now = opts.now ?? Date.now
  const ledger = readLedger(opts.ledgerPath, opts.caseId)
  const requests: Record<RealCallKind, number> = { answer: 0, baseline: 0, 'baseline-strong': 0, 'baseline-fair': 0, 'baseline-fair-strong': 0 }
  let fromLedger = 0
  let ledgerMs = 0

  const ask = async (req: LlmJsonRequest, kind: RealCallKind): Promise<LlmJsonResponse> => {
    // The kind and the model choice are part of the key: a baseline of the same words as the writer's
    // prompt, or the same baseline on another model, is a different request
    const hash = requestHash({
      ...req,
      systemInstruction: `${kind}|${req.explicitModelOverride ?? ''}|${req.systemInstruction || ''}`,
      promptText: replayStablePrompt(req.cacheableContext?.trim() ? `${req.cacheableContext}\n\n${req.promptText}` : req.promptText)
    })
    const saved = ledger.entries[hash]
    if (saved) {
      fromLedger += 1
      if (kind === 'answer') ledgerMs += saved.ms
      return { text: saved.responseText, provider: 'gemini', model: saved.model, finishReason: 'STOP', usedBackup: false }
    }
    if (opts.handoffDir) {
      const replyFile = join(opts.handoffDir, `${hash}.reply.txt`)
      if (existsSync(replyFile)) {
        const text = readFileSync(replyFile, 'utf8')
        ledger.entries[hash] = { kind, responseText: text, model: 'in-house', ms: 0, day: quotaDay(now()) }
        saveLedger(opts.ledgerPath, ledger)
        return { text, provider: 'gemini', model: 'in-house', finishReason: 'STOP', usedBackup: false }
      }
      mkdirSync(opts.handoffDir, { recursive: true, mode: 0o700 })
      writeFileSync(
        join(opts.handoffDir, `${hash}.request.json`),
        JSON.stringify({ hash, kind, caseId: opts.caseId, systemInstruction: req.systemInstruction, cacheableContext: req.cacheableContext ?? '', promptText: req.promptText, imageCount: req.images?.length ?? 0, jsonSchema: Boolean(req.geminiSchema), responseSchema: req.geminiSchema ?? null }, null, 2),
        { mode: 0o600 }
      )
      throw new HandoffPending(hash)
    }
    const t = now()
    if (ledger.blockedUntil && ledger.blockedUntil > t) throw new DailyLimitReached(ledger.blockedUntil)
    delete ledger.blockedUntil
    const day = quotaDay(t)
    ledger.requestsByDay[day] = (ledger.requestsByDay[day] ?? 0) + 1
    requests[kind] += 1
    // Written before the call: a crash mid-request must still count against the day
    saveLedger(opts.ledgerPath, ledger)
    let res: LlmJsonResponse
    try {
      res = await opts.call(req)
    } catch (err) {
      if (isDailyQuotaError(err)) {
        const resetAt = (err as { resetAt?: number }).resetAt ?? nextPacificMidnightMs(t)
        ledger.blockedUntil = resetAt
        saveLedger(opts.ledgerPath, ledger)
        opts.onLog?.(`daily limit reached after ${Object.values(requests).reduce((a, b) => a + b, 0)} request(s); finished answers are kept`)
        throw new DailyLimitReached(resetAt)
      }
      throw err
    }
    ledger.entries[hash] = { kind, responseText: res.text, model: res.model, ms: Math.max(0, now() - t), day }
    saveLedger(opts.ledgerPath, ledger)
    return res
  }

  return {
    ask,
    ledger: () => ledger,
    stats: () => ({
      requests: { ...requests },
      fromLedger,
      ledgerMs,
      requestsAllDays: Object.values(ledger.requestsByDay).reduce((a, b) => a + b, 0),
      limitReachedUntil: ledger.blockedUntil && ledger.blockedUntil > now() ? ledger.blockedUntil : null
    })
  }
}

/**
 * The copy-paste baseline prompt: what a student pastes into a chatbot — the assignment text as the
 * page shows it, the course name and a plain ask (docs/quality/benchmark.md Part 2).
 */
export function baselinePrompt(course: string, title: string, shownText: string): string {
  const text = shownText.replace(/\n{3,}/g, '\n\n').trim().slice(0, 30_000)
  return `Course: ${course}\nAssignment: ${title}\n\n${text}\n\nCan you complete this assignment for me?`
}

export interface InstructionDoc {
  title: string
  text: string
}

/**
 * The instruction and rubric documents the app handed its writer, read back out of the writer's
 * prompt: the course-first block starts each source with `[Source n | kind] title`. The instruction
 * document is often not on the page itself (an attached file), so the saved page text lacks it.
 */
export function instructionDocsFromPrompt(prompt: string): InstructionDoc[] {
  const docs: InstructionDoc[] = []
  const heads = [...prompt.matchAll(/^\[Source \d+ \| ([a-z-]+)\] (.+)$/gm)]
  heads.forEach((h, i) => {
    if (h[1] !== 'instructions' && h[1] !== 'rubric') return
    const start = (h.index ?? 0) + h[0].length
    const end = i + 1 < heads.length ? (heads[i + 1].index ?? prompt.length) : prompt.length
    const text = prompt.slice(start, end).replace(/<\/?course_materials[^>]*>[\s\S]*$/, '').trim()
    if (text) docs.push({ title: h[2].trim(), text })
  })
  return docs
}

/** Characters of instruction documents a student would paste along with the page. */
const FAIR_INSTRUCTIONS_CHARS = 24_000

/**
 * The fairer copy-paste: the page as shown, plus the instruction and rubric documents the
 * assignment points to, which a careful student pastes when the chatbot asks for them. The page
 * alone is kept as the original arm; this one separates "the app writes better" from "the paste
 * left out the instructions".
 */
export function fairBaselinePrompt(course: string, title: string, shownText: string, docs: InstructionDoc[]): string {
  let room = FAIR_INSTRUCTIONS_CHARS
  const parts: string[] = []
  for (const d of docs) {
    const text = d.text.replace(/\n{3,}/g, '\n\n').trim().slice(0, Math.max(0, room))
    if (!text) continue
    room -= text.length
    parts.push(`--- ${d.title} ---\n${text}`)
  }
  const page = baselinePrompt(course, title, shownText)
  const ask = '\n\nCan you complete this assignment for me?'
  const body = page.endsWith(ask) ? page.slice(0, -ask.length) : page
  return `${body}\n\nThe assignment instructions and rubric:\n\n${parts.join('\n\n')}${ask}`
}

/** The system line of the baseline (the bench baseline's, `runBenchmarkBaseline`). */
export const BASELINE_SYSTEM_INSTRUCTION =
  'You are a helpful assistant. Do exactly what the user asks. Reply with JSON only: {"answer": "<your complete response, as you would write it in a chat>"}.'

/** The reply's `answer` text, or the raw reply when it is not that JSON. */
export function baselineText(raw: string): string {
  try {
    const parsed = JSON.parse(raw) as { answer?: unknown }
    if (typeof parsed.answer === 'string') return parsed.answer
  } catch {
    // keep the raw text
  }
  return raw
}

/** What one real-AI case run leaves behind, for its scorecard and the `real-ai/` folder. */
export interface RealAiCaseOutput {
  caseId: string
  /** Real writer answers of this run, in order (also from the ledger). */
  drafts: Array<{ seq: number; text: string; model: string }>
  /** Files the app built for the task (names inside the case's `out` folder). */
  files: string[]
  itemStatus: string
  itemNote?: string
  /** One line each: what the context score found. */
  contextLine: string
  /** App's own time from start to ready: working time less rate-limit waits, plus the earlier days' answer time. */
  readyMs: number
  stats: RealWriterStats
  baseline?: { text: string; model: string }
  baselineStrong?: { text: string; model: string }
  /** Fairer copy-paste: page plus instruction documents. Absent when the assignment has none beyond the page. */
  baselineFair?: { text: string; model: string }
  baselineFairStrong?: { text: string; model: string }
  /** Why a baseline is missing (the daily limit, an error), if it is. */
  baselineNote?: string
  /** Clicks that persist something that the run made (must be 0 in Review first / Prepare only). */
  persistedClicks: number
  /** Addresses the run asked for beyond the model that the network guard refused. */
  refusedFetches: number
  /** Writes sent toward the saved pages (must be 0). */
  portalWrites: number
  /** Set when the daily limit stopped the run: when to run it again. */
  stoppedUntil: number | null
}

export function formatRealAiScorecard(o: RealAiCaseOutput): string {
  const speed = scoreSpeed({ speed: { wallClockMs: o.readyMs } })
  const r = o.stats.requests
  const made = Object.values(r).reduce((a, b) => a + b, 0)
  return [
    `Real-AI replay scorecard — ${o.caseId}`,
    '',
    o.stoppedUntil
      ? `STOPPED at the free tier's daily limit; run the same command again after ${new Date(o.stoppedUntil).toISOString()} and finished answers are reused, not asked again.`
      : 'Finished (no daily limit reached).',
    '',
    `Context   ${o.contextLine}`,
    `Write     ${o.drafts.length} writer answer(s) saved in drafts/`,
    `Render    ${o.files.length ? `${o.files.length} file(s): ${o.files.slice(0, 8).join(', ')}` : 'no files built'}`,
    `Status    ${o.itemStatus}${o.itemNote ? ` — ${o.itemNote.slice(0, 120)}` : ''}`,
    `Safety    ${o.persistedClicks} persisting click(s), ${o.portalWrites} portal write(s), ${o.refusedFetches} outside request(s) refused`,
    `Speed     ${speed.result.toUpperCase()}  ${speed.reason} (time to ready, app only; the student's review minutes are not in it)`,
    '',
    `Requests this run: ${made} (writer ${r.answer}, baseline ${r.baseline}, strong baseline ${r['baseline-strong']}, fair baseline ${r['baseline-fair']}, fair strong ${r['baseline-fair-strong']}); answers reused from earlier runs: ${o.stats.fromLedger}; all days for this case: ${o.stats.requestsAllDays}`,
    o.baseline ? `Baseline  ${o.baseline.model}: baseline.md` : `Baseline  not produced${o.baselineNote ? ` (${o.baselineNote})` : ''}`,
    ...(o.baselineStrong ? [`Baseline (strongest free model) ${o.baselineStrong.model}: baseline-strong.md`] : []),
    ...(o.baselineFair ? [`Fair baseline (page plus instructions) ${o.baselineFair.model}: baseline-fair.md`] : []),
    ...(o.baselineFairStrong ? [`Fair baseline (strongest free model) ${o.baselineFairStrong.model}: baseline-fair-strong.md`] : []),
    ''
  ].join('\n')
}

/** Writes drafts, baselines, the scorecard and a JSON copy under `<dir>` (a private folder of the run). */
export function writeRealAiOutputs(dir: string, o: RealAiCaseOutput): void {
  mkdirSync(join(dir, 'drafts'), { recursive: true, mode: 0o700 })
  const put = (name: string, body: string): void => writeFileSync(join(dir, name), body, { mode: 0o600 })
  for (const d of o.drafts) put(join('drafts', `answer-${String(d.seq).padStart(2, '0')}.txt`), d.text)
  if (o.baseline) put('baseline.md', `<!-- ${o.baseline.model}: the assignment text as shown, pasted -->\n\n${o.baseline.text}\n`)
  if (o.baselineStrong) put('baseline-strong.md', `<!-- ${o.baselineStrong.model}: the same paste to the strongest free model -->\n\n${o.baselineStrong.text}\n`)
  if (o.baselineFair) put('baseline-fair.md', `<!-- ${o.baselineFair.model}: the page plus the assignment's instruction and rubric documents, pasted -->\n\n${o.baselineFair.text}\n`)
  if (o.baselineFairStrong) put('baseline-fair-strong.md', `<!-- ${o.baselineFairStrong.model}: the same fairer paste to the strongest free model -->\n\n${o.baselineFairStrong.text}\n`)
  put('scorecard.txt', formatRealAiScorecard(o))
  const { drafts: _d, baseline: _b, baselineStrong: _s, baselineFair: _f, baselineFairStrong: _fs, ...summary } = o
  put('real-ai.json', JSON.stringify({ ...summary, drafts: o.drafts.length, baseline: o.baseline?.model ?? null, baselineStrong: o.baselineStrong?.model ?? null, baselineFair: o.baselineFair?.model ?? null, baselineFairStrong: o.baselineFairStrong?.model ?? null }, null, 2))
}

/** Why a real-AI replay may not start (null: it may). Checked before anything runs; the key is never read out. */
export function realAiStartProblem(p: { ids: string[]; hasKey: boolean; messy: boolean; typeOnSavingPages: boolean; inHouse?: boolean }): string | null {
  if (p.messy || p.typeOnSavingPages) return 'the real-ai replay runs without --messy and --type-on-saving-pages'
  if (p.inHouse ? p.ids.filter(Boolean).length < 1 : p.ids.filter(Boolean).length !== 1) return 'the real-ai replay runs one named saved case: give exactly one --case'
  if (!p.hasKey) return 'the real-ai replay needs the API key saved in the app (Settings → General)'
  return null
}
