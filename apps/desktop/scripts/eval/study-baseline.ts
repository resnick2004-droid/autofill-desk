/**
 * The copy-paste baseline for the study match-up (NOT-38 goal 3): what a student gets by pasting the course's
 * reading into a chatbot and asking for a practice quiz for the test. Same model and key as the app's question
 * writer, the same reading (cut by the same rule and to the same size the writer is shown), no anchors, no checks.
 *
 *   GEMINI_API_KEY=… node study-baseline.cjs <eval-set> <case-id>...
 *
 * Writes `<eval-set>/_study/<case-id>/baseline.json` (private, next to the case). Prints ids and counts only.
 */
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { routeStructuredJson } from '../../electron/services/autofill/llm-router'
import { documentsBlock, WRITER_READ_CHARS } from '../../electron/services/autofill/portal/study/practice/question-writer'
import { baselineText, BASELINE_SYSTEM_INSTRUCTION } from '../../electron/services/autofill/eval/real-ai'
import { STUDY_CASES_DIR, type StudyEvalCase } from '../../electron/services/autofill/eval/study-eval'

/** What a student types after pasting the reading. */
export function baselineAsk(c: Pick<StudyEvalCase, 'course' | 'exam'>): string {
  return `Course: ${c.course}\nI have a test coming up: ${c.exam.title}. ${c.exam.about ?? ''}\n\nWrite me a practice quiz for it, with the answers.`
}

async function main(): Promise<void> {
  const [root, ...ids] = process.argv.slice(2)
  const key = process.env.GEMINI_API_KEY || ''
  if (!root || ids.length === 0 || !key) throw new Error('usage: GEMINI_API_KEY=… study-baseline <eval-set> <case-id>...')
  for (const id of ids) {
    const dir = join(root, STUDY_CASES_DIR, id)
    const c = JSON.parse(readFileSync(join(dir, 'study-case.json'), 'utf8')) as StudyEvalCase
    const sources = c.units.flatMap((u) => u.sources).map((s, i) => ({ id: `s${i}`, title: s.title, text: s.text }))
    const pasted = documentsBlock(sources)
    const res = await routeStructuredJson({
      systemInstruction: BASELINE_SYSTEM_INSTRUCTION,
      promptText: `${pasted}\n\n${baselineAsk(c)}`,
      tier: 'turbo',
      taskRole: 'scan',
      apiKey: key,
      thinkingLevel: 'LOW',
      maxOutputTokens: 8192,
      signal: AbortSignal.timeout(300_000)
    })
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'baseline.json'), JSON.stringify({ model: res.model, pastedChars: pasted.length, readBudget: WRITER_READ_CHARS, text: baselineText(res.text) }, null, 2), { mode: 0o600 })
    const done = `[baseline] ${id}: ${res.model}, ${baselineText(res.text).length} characters`
    console.log(done)
    appendFileSync(join(root, 'study-baseline.log'), done + '\n')
  }
}

main().catch((e) => {
  const line = `[baseline] ${String(e instanceof Error ? e.message : e).slice(0, 200)}`
  console.error(line)
  // A protected run's own output is not returned to the person starting it; the reason is kept beside the cases
  try { appendFileSync(join(process.argv[2] ?? '.', 'study-baseline.log'), line + '\n') } catch { /* no folder to write to */ }
  process.exit(1)
})
