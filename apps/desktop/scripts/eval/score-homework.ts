/**
 * `npm run eval:homework -- <case id>` — scores the app's saved real-AI answers for one graded
 * homework page against the key read off that page (eval/answer-key.ts), and writes the key sheet
 * a blind grader checks the copy-paste arms against. Reads app data only; makes no request.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { appChoices, buildAnswerKey, keySheet, scoreAppAgainstKey, type AppAnswer, type SavedControl } from '../../electron/services/autofill/eval/answer-key'

const id = process.argv[2]
if (!id) throw new Error('give the case id, e.g. econ321-ch3-hw')
const root = process.env.AUTOFILL_APP_DATA || join(homedir(), 'Library', 'Application Support', '@copilot', 'desktop')
const controls = (JSON.parse(readFileSync(join(root, 'page-corpus', `${id}.json`), 'utf8')) as { controls: SavedControl[] }).controls
const key = buildAnswerKey(controls, readFileSync(join(root, 'eval-set', id, '_src', 'entry.txt'), 'utf8'))

const runs = join(root, 'eval-runs')
const latest = readdirSync(runs).filter((d) => existsSync(join(runs, d, id, 'real-ai', 'drafts'))).sort().pop()
if (!latest) throw new Error(`no real-ai run saved for ${id}`)
const drafts = join(runs, latest, id, 'real-ai', 'drafts')
const answers: AppAnswer[] = readdirSync(drafts).sort().flatMap((f) => (JSON.parse(readFileSync(join(drafts, f), 'utf8')) as { answers?: AppAnswer[] }).answers ?? [])
const score = scoreAppAgainstKey(key, appChoices(answers))
const sheet = join(runs, latest, id, 'real-ai', 'answer-key.txt')
writeFileSync(sheet, `${keySheet(key)}\n`, { mode: 0o600 })
console.log(`${id}: ${score.correct}/${score.keyed} keyed parts right (${score.answered} of ${score.parts} parts answered); key sheet: ${sheet}`)
for (const m of score.missed) console.log(`  Q${m.question}${m.part}: wanted "${m.wanted.slice(0, 60)}", app ${m.got === null ? 'left blank' : `chose "${m.got.slice(0, 60)}"`}`)
