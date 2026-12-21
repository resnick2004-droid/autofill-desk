/**
 * Real-AI replay (eval/real-ai.ts, eval/llm-tap.ts `writer`). Intent: the captain's ask to replay one
 * saved real assignment with the real writer on the free key, stop cleanly at the free tier's daily
 * limit and resume the next day without redoing finished calls. No test here makes a network call:
 * the model is a counting stand-in behind the real ledger, and a fetch spy fails the suite on any
 * outgoing request.
 */
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DOM_SYSTEM_INSTRUCTION } from '../../electron/services/autofill/dom-solver'
import { createEvalTap } from '../../electron/services/autofill/eval/llm-tap'
import {
  baselinePrompt,
  fairBaselinePrompt,
  instructionDocsFromPrompt,
  baselineText,
  createRealWriter,
  DailyLimitReached,
  HandoffPending,
  formatRealAiScorecard,
  quotaDay,
  realAiStartProblem,
  writeRealAiOutputs,
  type RealAiCaseOutput
} from '../../electron/services/autofill/eval/real-ai'
import { EXTRACTION_SYSTEM } from '../../electron/services/autofill/portal/deliver/spec-coverage'
import type { LlmJsonRequest, LlmJsonResponse } from '../../electron/services/autofill/llm-router'
import type { TestSuite } from './suites'

const req = (systemInstruction: string, promptText: string): LlmJsonRequest => ({
  apiKey: 'AIzaEVAL-placeholder-key-not-real',
  tier: 'turbo',
  systemInstruction,
  promptText,
  signal: AbortSignal.timeout(5_000)
})

const ok = (text: string): LlmJsonResponse => ({ text, provider: 'gemini', model: 'gemini-3.5-flash-lite', finishReason: 'STOP', usedBackup: false })

/** Gemini's own wording for the free tier's per-day cap (what the router rethrows). */
const DAILY_CAP_ERROR =
  '{"error":{"code":429,"message":"You exceeded your current quota. * Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 20, model: gemini-3.5-flash GenerateRequestsPerDayPerProjectPerModel-FreeTier","status":"RESOURCE_EXHAUSTED"}}'

const DAY1 = Date.parse('2026-12-20T18:00:00Z')
const DAY2 = Date.parse('2026-12-21T18:00:00Z')

export const suite: TestSuite = {
  name: 'Real-AI replay (live writer seam, daily-limit stop and next-day resume, scorecard, refusals)',
  run: async (ctx) => {
    const realFetch = globalThis.fetch
    let fetchCalls = 0
    globalThis.fetch = (async () => {
      fetchCalls++
      throw new Error('no network in this suite')
    }) as typeof fetch
    const dir = mkdtempSync(join(tmpdir(), 'eval-real-ai-'))
    try {
      ctx.step?.('the real writer answers `answer` calls; helper calls stay on the cassette')
      let modelCalls = 0
      const writer = createRealWriter({
        ledgerPath: join(dir, 'seam', 'ledger.json'),
        caseId: 'seam',
        call: async () => {
          modelCalls++
          return ok('Draft from the real writer: supply rises when price rises.')
        },
        now: () => DAY1
      })
      const tap = createEvalTap({ caseId: 'seam', mode: 'real-ai', writer: (r) => writer.ask(r, 'answer') })
      const answered = await tap.intercept(req(DOM_SYSTEM_INSTRUCTION, 'Q1. Explain supply.'))
      assert.equal(answered?.text, 'Draft from the real writer: supply rises when price rises.')
      assert.equal(tap.calls()[0].purpose, 'answer')
      assert.equal(tap.calls()[0].answeredBy, 'live')
      assert.equal(tap.standIns().length, 0, 'no stand-in answer is made when the writer answers')
      const helper = await tap.intercept(req(EXTRACTION_SYSTEM, 'List the requirements.'))
      assert.ok(helper)
      assert.equal(tap.calls()[1].purpose, 'requirements')
      assert.equal(tap.calls()[1].answeredBy, 'stand-in', 'a helper call is not sent to the model')
      assert.equal(modelCalls, 1, 'one request: the writer only')

      const plain = createEvalTap({ caseId: 'plain', mode: 'replay' })
      await plain.intercept(req(DOM_SYSTEM_INSTRUCTION, 'Q1. Explain supply.'))
      assert.equal(plain.calls()[0].answeredBy, 'stand-in', 'without a writer the answer stays the stand-in')

      ctx.step?.('daily limit stops cleanly, then the next day reuses finished answers')
      let attempts = 0
      let dailyCapOn = true
      const ledgerPath = join(dir, 'resume', 'ledger.json')
      const make = (now: number) =>
        createRealWriter({
          ledgerPath,
          caseId: 'resume',
          now: () => now,
          call: async (r) => {
            attempts++
            // The third distinct prompt of day 1 meets the cap
            if (dailyCapOn && r.promptText === 'stage 3') throw new Error(DAILY_CAP_ERROR)
            return ok(`answer to ${r.promptText}`)
          }
        })
      const day1 = make(DAY1)
      assert.equal((await day1.ask(req('writer', 'stage 1'), 'answer')).text, 'answer to stage 1')
      assert.equal((await day1.ask(req('writer', 'stage 2'), 'answer')).text, 'answer to stage 2')
      await assert.rejects(() => day1.ask(req('writer', 'stage 3'), 'answer'), DailyLimitReached)
      assert.equal(attempts, 3)
      // Once the limit has answered, nothing else is asked until the quota day rolls over
      await assert.rejects(() => day1.ask(req('writer', 'stage 4'), 'baseline'), DailyLimitReached)
      assert.equal(attempts, 3, 'no request is made after the daily limit answered')
      assert.ok(day1.stats().limitReachedUntil && day1.stats().limitReachedUntil! > DAY1)

      dailyCapOn = false
      const day2 = make(DAY2)
      assert.equal((await day2.ask(req('writer', 'stage 1'), 'answer')).text, 'answer to stage 1')
      assert.equal((await day2.ask(req('writer', 'stage 2'), 'answer')).text, 'answer to stage 2')
      assert.equal(attempts, 3, 'finished answers are served from the ledger, not asked again')
      assert.equal((await day2.ask(req('writer', 'stage 3'), 'answer')).text, 'answer to stage 3')
      assert.equal((await day2.ask(req('writer', 'stage 4'), 'baseline')).text, 'answer to stage 4')
      assert.equal(attempts, 5, 'only the unfinished calls were made')
      const s2 = day2.stats()
      assert.equal(s2.fromLedger, 2)
      assert.deepEqual(s2.requests, { answer: 1, baseline: 1, 'baseline-strong': 0, 'baseline-fair': 0, 'baseline-fair-strong': 0 })
      assert.equal(s2.requestsAllDays, 5)
      assert.equal(s2.limitReachedUntil, null)
      assert.deepEqual(day2.ledger().requestsByDay, { [quotaDay(DAY1)]: 3, [quotaDay(DAY2)]: 2 })

      ctx.step?.('the voice and angle the app draws anew each run do not change the ledger key')
      const withDraw = (archetype: string, seed: string): string =>
        `Write the post.\n<human_baseline_voice archetype="${archetype}" register="discussion">\nCONSISTENT STUDENT VOICE (${archetype})\n- Punctuation: ${archetype}\n</human_baseline_voice>\n<student_angle seed="${seed}" visual_language="photo-editorial">\n- UNIQUE FOCUS: ${seed}\n</student_angle>\nWeek 6 lecture text.`
      const keyed = createRealWriter({ ledgerPath: join(dir, 'stable', 'ledger.json'), caseId: 'stable', now: () => DAY1, call: async (r) => ok(`reply to ${r.promptText.slice(-20)}`) })
      const first = await keyed.ask(req('writer', withDraw('concise-analytical', 'm82crh')), 'answer')
      const again = await keyed.ask(req('writer', withDraw('structured-empirical', '7ohaee')), 'answer')
      assert.equal(again.text, first.text)
      assert.equal(keyed.stats().requests.answer, 1, 'the same task with another drawn voice is not asked twice')
      const other = await keyed.ask(req('writer', withDraw('concise-analytical', 'm82crh').replace('Week 6', 'Week 7')), 'answer')
      assert.notEqual(other.text, first.text)
      assert.equal(keyed.stats().requests.answer, 2, 'a changed assignment is a new request')

      ctx.step?.('a baseline and a writer call with the same words are different requests; a broken ledger is refused')
      assert.equal((await day2.ask(req('writer', 'stage 1'), 'baseline')).text, 'answer to stage 1')
      assert.equal(attempts, 6)
      const { writeFileSync } = await import('node:fs')
      writeFileSync(ledgerPath, '{ not json')
      assert.throws(() => make(DAY2), /cannot be read/)

      ctx.step?.('scorecard carries the time-to-ready line and the request count; outputs land in the run folder')
      const out: RealAiCaseOutput = {
        caseId: 'econ-post',
        drafts: [{ seq: 4, text: 'Draft one', model: 'gemini-3.5-flash-lite' }],
        files: ['Post.md'],
        itemStatus: 'review-ready',
        contextLine: 'sources 3/3, requirement lines 5/5, noise 0%',
        readyMs: 245_000,
        stats: { requests: { answer: 2, baseline: 1, 'baseline-strong': 0, 'baseline-fair': 0, 'baseline-fair-strong': 0 }, fromLedger: 1, ledgerMs: 0, requestsAllDays: 4, limitReachedUntil: null },
        baseline: { text: 'Pasted answer', model: 'gemini-3.5-flash-lite' },
        persistedClicks: 0,
        refusedFetches: 0,
        portalWrites: 0,
        stoppedUntil: null
      }
      const card = formatRealAiScorecard(out)
      assert.match(card, /PASS {2}ready in 4m 05s/)
      assert.match(card, /Requests this run: 3 \(writer 2, baseline 1, strong baseline 0, fair baseline 0, fair strong 0\); answers reused from earlier runs: 1; all days for this case: 4/)
      assert.match(formatRealAiScorecard({ ...out, stoppedUntil: DAY2 }), /STOPPED at the free tier's daily limit/)
      assert.match(formatRealAiScorecard({ ...out, readyMs: 31 * 60_000 }), /WARN {2}ready in 31m 00s — past the 30-minute bar/)
      const caseDir = join(dir, 'run', 'econ-post', 'real-ai')
      writeRealAiOutputs(caseDir, out)
      assert.equal(readFileSync(join(caseDir, 'drafts', 'answer-04.txt'), 'utf8'), 'Draft one')
      assert.match(readFileSync(join(caseDir, 'baseline.md'), 'utf8'), /Pasted answer/)
      assert.ok(!existsSync(join(caseDir, 'baseline-strong.md')))
      assert.equal(JSON.parse(readFileSync(join(caseDir, 'real-ai.json'), 'utf8')).stats.requests.baseline, 1)

      ctx.step?.('baseline is the assignment as shown, asked plainly; reply JSON is unwrapped')
      const prompt = baselinePrompt('ECON 130', 'Week 6 post', 'Week 6 post\n\n\n\nWrite 250 words on monopolistic competition.')
      assert.equal(prompt, 'Course: ECON 130\nAssignment: Week 6 post\n\nWeek 6 post\n\nWrite 250 words on monopolistic competition.\n\nCan you complete this assignment for me?')
      assert.equal(baselineText('{"answer":"Hello"}'), 'Hello')
      assert.equal(baselineText('plain reply'), 'plain reply')

      ctx.step?.('the fairer paste adds the instruction and rubric documents after the page, inside a size cap, and asks the same plain question')
      const fair = fairBaselinePrompt('ECON 361', 'Mod 4 video reflection', 'Mod 4 video reflection\n\nSee the attached instructions.', [
        { title: 'Reflection instructions', text: 'Record a 3 minute reflection on the assigned video.' },
        { title: 'Rubric', text: 'Content 10 points. Delivery 5 points.' }
      ])
      assert.equal(
        fair,
        'Course: ECON 361\nAssignment: Mod 4 video reflection\n\nMod 4 video reflection\n\nSee the attached instructions.\n\nThe assignment instructions and rubric:\n\n--- Reflection instructions ---\nRecord a 3 minute reflection on the assigned video.\n\n--- Rubric ---\nContent 10 points. Delivery 5 points.\n\nCan you complete this assignment for me?'
      )
      const capped = fairBaselinePrompt('C', 'T', 'page', [{ title: 'Long', text: 'x'.repeat(40_000) }, { title: 'Second', text: 'never fits' }])
      assert.ok(!capped.includes('never fits') && capped.length < 25_000, 'the documents stop at the size cap')

      ctx.step?.('instruction and rubric documents are read back out of the writer prompt; readings are not')
      const writerPrompt = [
        '<course_materials>',
        'Indexed Course Sources: End of semester short paper assignment (instructions); Syllabus (syllabus)',
        '<course_materials course="ANTH/SUST-335-001">',
        '[Source 1 | instructions] End of semester short paper assignment',
        'Please write a three page summary of an environmental problem.',
        'Use at least three sources.',
        '',
        '[Source 2 | syllabus] 000 ANTH 335 Syllabus 2026 REVISED',
        'Office hours Tuesday.',
        '[Source 3 | rubric] Paper rubric',
        'Ecological change 5 points.',
        '</course_materials>',
        '</course_materials>',
        'Write the paper.'
      ].join('\n')
      assert.deepEqual(instructionDocsFromPrompt(writerPrompt), [
        { title: 'End of semester short paper assignment', text: 'Please write a three page summary of an environmental problem.\nUse at least three sources.' },
        { title: 'Paper rubric', text: 'Ecological change 5 points.' }
      ])
      assert.deepEqual(instructionDocsFromPrompt('no sources here'), [])

      ctx.step?.('a fair-baseline answer is a different request from the same words asked as the plain baseline')
      const fairDir = join(dir, 'fair')
      let fairCalls = 0
      const fairWriter = createRealWriter({ ledgerPath: join(fairDir, 'ledger.json'), caseId: 'fair', call: async () => { fairCalls++; return ok('x') }, now: () => DAY1 })
      await fairWriter.ask(req('b', 'same words'), 'baseline')
      await fairWriter.ask(req('b', 'same words'), 'baseline-fair')
      assert.equal(fairCalls, 2)
      assert.equal(fairWriter.stats().requests['baseline-fair'], 1)

      ctx.step?.('in-house mode: an unanswered request is written out and stops the run; a reply file answers it with no model call')
      const handoffDir = join(dir, 'handoff')
      let handoffCalls = 0
      const inHouse = () => createRealWriter({ ledgerPath: join(dir, 'ih', 'ledger.json'), caseId: 'ih', handoffDir, call: async () => { handoffCalls++; return ok('never') }, now: () => DAY1 })
      const pending = await inHouse().ask(req('writer', 'Q1. Explain supply.'), 'answer').catch((e: unknown) => e)
      assert.ok(pending instanceof HandoffPending)
      const written = JSON.parse(readFileSync(join(handoffDir, `${(pending as HandoffPending).hash}.request.json`), 'utf8'))
      assert.equal(written.promptText, 'Q1. Explain supply.')
      assert.equal(written.kind, 'answer')
      writeFileSync(join(handoffDir, `${(pending as HandoffPending).hash}.reply.txt`), 'Supply rises with price.')
      const served = await inHouse().ask(req('writer', 'Q1. Explain supply.'), 'answer')
      assert.deepEqual([served.text, served.model], ['Supply rises with price.', 'in-house'])
      assert.equal(handoffCalls, 0, 'no model was called')
      assert.deepEqual(inHouse().stats().requests, { answer: 0, baseline: 0, 'baseline-strong': 0, 'baseline-fair': 0, 'baseline-fair-strong': 0 }, 'an in-house reply is not counted as a quota request')

      ctx.step?.('refused without the key, without exactly one named case, and beside messy mode')
      const base = { ids: ['econ-post'], hasKey: true, messy: false, typeOnSavingPages: false }
      assert.equal(realAiStartProblem(base), null)
      assert.match(realAiStartProblem({ ...base, hasKey: false }) ?? '', /needs the API key/)
      assert.match(realAiStartProblem({ ...base, ids: [] }) ?? '', /exactly one --case/)
      assert.match(realAiStartProblem({ ...base, ids: ['a', 'b'] }) ?? '', /exactly one --case/)
      assert.match(realAiStartProblem({ ...base, messy: true }) ?? '', /without --messy/)

      assert.equal(fetchCalls, 0, 'nothing reached the network')
    } finally {
      globalThis.fetch = realFetch
      rmSync(dir, { recursive: true, force: true })
    }
  }
}
