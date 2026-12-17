export const meta = {
  name: 'eval-round',
  description: 'One eval round: run the offline eval, then explain the failing cases (cheap model; Opus only for patterns shared by 2+ cases)',
  whenToUse:
    'After a product change, or to plan the next fix (docs/quality/process.md §0, .agents/workflows/build-verify-review.md). Offline only: saved pages, no portal, no model calls. args (optional): { runDir: "<absolute path of an existing eval run folder>", evalSet: "<absolute path of the eval set>", onlyCases: ["<caseId>", …], reviewModel: "sonnet" | "haiku" | "opus" }',
  phases: [
    { title: 'Run eval', detail: 'npm run eval on the whole set (rules, free), or read an existing run' },
    { title: 'Audit packages', detail: 'context-auditor, failing cases only', model: 'sonnet' },
    { title: 'Explain losses', detail: 'loss-analyst, one per failing case', model: 'sonnet' },
    { title: 'Root causes', detail: 'one deep read per failure code shared by 2+ cases', model: 'opus' }
  ]
}

// The scores come from the eval command (rules, fast and free) and are computed first. Agents add
// judgment and explanation only, and only where a rule failed: a passing case is not read by any
// agent. Per-case reading runs on a cheaper model; the strongest model is kept for failure codes
// that repeat across two or more cases. The orchestrator groups the notes and decides what to fix.

const APP_DATA = '~/Library/Application Support/@copilot/desktop'
const given = args && typeof args === 'object' ? args : {}
const evalSet = given.evalSet || `${APP_DATA}/eval-set`
const only = Array.isArray(given.onlyCases) ? given.onlyCases : null
const REVIEW_MODEL = ['sonnet', 'haiku', 'opus'].includes(given.reviewModel) ? given.reviewModel : 'sonnet'
const PATTERN_MODEL = 'opus'
// Cases read in one root-cause pass at most; any others are named in the log, not dropped silently.
const PATTERN_CASES_MAX = 6

const RUN_SCHEMA = {
  type: 'object',
  properties: {
    runDir: { type: 'string' },
    codeRev: { type: 'string' },
    overallLine: { type: 'string' },
    cases: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          contextPass: { type: 'boolean' },
          deliveryPass: { type: 'boolean' },
          codes: { type: 'array', items: { type: 'string' } }
        },
        required: ['id', 'contextPass', 'deliveryPass', 'codes']
      }
    }
  },
  required: ['runDir', 'cases']
}

const PRIVACY =
  'Everything in the eval set and the run folder is a real student\'s private coursework: quote at most 60 characters at a time, never copy it anywhere, and report ids, counts and short labels only.'

phase('Run eval')
const run = await agent(
  given.runDir
    ? `Read "${given.runDir}/summary.json" (an eval run summary; see apps/desktop/electron/services/autofill/eval/types.ts, EvalSummary). Do not run anything. Return runDir = "${given.runDir}", codeRev, overallLine (one line: cases, context pass count and mean recall, delivery pass count and mean landed) and for every case its id, contextPass, deliveryPass and the distinct failure codes. ${PRIVACY}`
    : `From the repository root run \`npm run eval\` once (offline: saved pages, no portal, no model calls; it takes one to three minutes; do not pass --record). If it prints an error instead of a report, return runDir = "" and put the error (no private text) in overallLine. Otherwise read the "run folder" path it prints, then "<run folder>/summary.json", and return runDir, codeRev, overallLine (one line: cases, context pass count and mean recall, delivery pass count and mean landed) and for every case its id, contextPass, deliveryPass and the distinct failure codes. Change no files. ${PRIVACY}`,
  { label: given.runDir ? 'read run' : 'npm run eval', phase: 'Run eval', schema: RUN_SCHEMA, agentType: 'general-purpose', effort: 'low' }
)
if (!run || !run.runDir) return { ok: false, error: (run && run.overallLine) || 'the eval did not produce a run folder' }

const cases = run.cases.filter((c) => !only || only.includes(c.id))
const failing = cases.filter((c) => !c.contextPass || !c.deliveryPass)
log(`${run.overallLine || ''} — ${cases.length - failing.length} passing case(s) need no reading; auditing and explaining ${failing.length} failing case(s) on ${REVIEW_MODEL}`)

const asText = (v) => (typeof v === 'string' ? v : JSON.stringify(v || null))
const caseFiles = (id) =>
  `Case "${id}". Assignment and sheet: "${evalSet}/${id}/case.json", "${evalSet}/${id}/expected.json", "${evalSet}/${id}/_src/entry.txt" (the assignment page as text, when present). What the harness did in this run: "${run.runDir}/${id}/package.json" (every model request: purpose, system instruction, prompt text, the materials list), "${run.runDir}/${id}/delivery.json" (where each part of the stand-in answer landed), "${run.runDir}/${id}/result.json" (the rule scores and failure notes). The run log for all cases is "${run.runDir}/app.log" (search it for the case id). The answer in this run is a fixed stand-in with markers, not model writing: do not judge it.`

// Failing cases only: one auditor, then one analyst, per case; no stage needs the other cases' results.
const notes = await pipeline(
  failing,
  (c) =>
    agent(`${caseFiles(c.id)} Rule result: context ${c.contextPass ? 'pass' : 'fail'}, delivery ${c.deliveryPass ? 'pass' : 'fail'}, codes: ${c.codes.join(', ') || 'none'}. Audit the package: the calls with purpose "answer" are what the writer received. ${PRIVACY}`, {
      label: `audit:${c.id}`,
      phase: 'Audit packages',
      agentType: 'context-auditor',
      model: REVIEW_MODEL
    }).then((audit) => ({ id: c.id, audit })),
  (prev, c) =>
    agent(
      `${caseFiles(c.id)} Rule result: context ${c.contextPass ? 'pass' : 'fail'}, delivery ${c.deliveryPass ? 'pass' : 'fail'}, codes: ${c.codes.join(', ') || 'none'}. The auditor's notes on the package: ${asText(prev.audit).slice(0, 3000)} Explain the loss. ${PRIVACY}`,
      { label: `loss:${c.id}`, phase: 'Explain losses', agentType: 'loss-analyst', model: REVIEW_MODEL }
    ).then((loss) => ({ ...prev, loss }))
)

const done = notes.filter(Boolean)
if (done.length < failing.length) log(`${failing.length - done.length} failing case(s) returned no notes (agent skipped or failed)`)

// Failure codes shared by two or more failing cases get one deep read each, across those cases.
const byCode = {}
for (const c of failing) for (const code of c.codes) (byCode[code] = byCode[code] || []).push(c.id)
const repeated = Object.entries(byCode).filter(([, ids]) => ids.length >= 2)
const noteOf = (id) => {
  const n = done.find((x) => x.id === id)
  return n ? asText(n.loss).slice(0, 1500) : '(no note)'
}
const patterns = (
  await parallel(
    repeated.map(([code, ids]) => () => {
      const read = ids.slice(0, PATTERN_CASES_MAX)
      if (ids.length > read.length) log(`root cause "${code}": reading ${read.length} of ${ids.length} cases; not read: ${ids.slice(read.length).join(', ')}`)
      return agent(
        `The failure code "${code}" occurs in ${ids.length} cases of one eval run: ${ids.join(', ')}. Read these ${read.length}: ${read.map((id) => caseFiles(id)).join(' ')} Per-case notes from a first read: ${read.map((id) => `[${id}] ${noteOf(id)}`).join(' ')} Decide from the files, not from the notes alone: is one shared gap in the harness behind these cases, or several? For each gap name the first stage where it goes wrong, the bucket (A context or D delivery; B is recorded only), the cases it explains, and the general capability that is missing. Do not propose a fix for one assignment or one site. ${PRIVACY}`,
        { label: `pattern:${code}`, phase: 'Root causes', agentType: 'loss-analyst', model: PATTERN_MODEL }
      ).then((rootCause) => ({ code, cases: ids, rootCause }))
    })
  )
).filter(Boolean)

return {
  ok: true,
  runDir: run.runDir,
  codeRev: run.codeRev || '',
  overall: run.overallLine || '',
  reviewModel: REVIEW_MODEL,
  cases: cases.map((c) => ({ id: c.id, contextPass: c.contextPass, deliveryPass: c.deliveryPass, codes: c.codes })),
  notes: done,
  patterns,
  nextStep:
    failing.length > 0
      ? 'Pick the highest-count shared root cause above and execute it via .agents/workflows/build-verify-review.md (fix in an isolated workspace, run npm run check + full npm run eval, keep only if scores rise without regressions, then run code-reviewer and doc-syncer).'
      : 'All eval cases passed — no harness fixes needed.'
}
