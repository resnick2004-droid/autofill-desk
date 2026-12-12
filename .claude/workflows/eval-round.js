export const meta = {
  name: 'eval-round',
  description: 'One eval round: run the offline eval, audit each package, explain each failing case',
  whenToUse:
    'After a product change, or to plan the next fix (docs/quality/process.md §0, docs/handoff.md §8). Offline only: saved pages, no portal, no model calls. args (optional): { runDir: "<absolute path of an existing eval run folder>", evalSet: "<absolute path of the eval set>", onlyCases: ["<caseId>", …] }',
  phases: [
    { title: 'Run eval', detail: 'npm run eval on the whole set, or read an existing run' },
    { title: 'Audit packages', detail: 'context-auditor, one per case' },
    { title: 'Explain losses', detail: 'loss-analyst, one per failing case' }
  ]
}

// The scores come from the eval command (rules). The agents add judgment and explanation only;
// the orchestrator groups their notes into failure types and decides what to fix.

const APP_DATA = '~/Library/Application Support/@copilot/desktop'
const given = args && typeof args === 'object' ? args : {}
const evalSet = given.evalSet || `${APP_DATA}/eval-set`
const only = Array.isArray(given.onlyCases) ? given.onlyCases : null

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
log(`${run.overallLine || ''} — auditing ${cases.length} package(s), explaining ${failing.length} failing case(s)`)

const caseFiles = (id) =>
  `Case "${id}". Assignment and sheet: "${evalSet}/${id}/case.json", "${evalSet}/${id}/expected.json", "${evalSet}/${id}/_src/entry.txt" (the assignment page as text, when present). What the harness did in this run: "${run.runDir}/${id}/package.json" (every model request: purpose, system instruction, prompt text, the materials list), "${run.runDir}/${id}/delivery.json" (where each part of the stand-in answer landed), "${run.runDir}/${id}/result.json" (the rule scores and failure notes). The run log for all cases is "${run.runDir}/app.log" (search it for the case id). The answer in this run is a fixed stand-in with markers, not model writing: do not judge it.`

// One auditor and (for failing cases) one analyst per case; no stage needs the other cases' results.
const notes = await pipeline(
  cases,
  (c) =>
    agent(`${caseFiles(c.id)} Audit the package: the calls with purpose "answer" are what the writer received. ${PRIVACY}`, {
      label: `audit:${c.id}`,
      phase: 'Audit packages',
      agentType: 'context-auditor'
    }).then((audit) => ({ id: c.id, audit })),
  (prev, c) =>
    !c.contextPass || !c.deliveryPass
      ? agent(
          `${caseFiles(c.id)} Rule result: context ${c.contextPass ? 'pass' : 'fail'}, delivery ${c.deliveryPass ? 'pass' : 'fail'}, codes: ${c.codes.join(', ') || 'none'}. The auditor's notes on the package: ${typeof prev.audit === 'string' ? prev.audit.slice(0, 3000) : JSON.stringify(prev.audit || null).slice(0, 3000)} Explain the loss. ${PRIVACY}`,
          { label: `loss:${c.id}`, phase: 'Explain losses', agentType: 'loss-analyst' }
        ).then((loss) => ({ ...prev, loss }))
      : prev
)

const done = notes.filter(Boolean)
if (done.length < cases.length) log(`${cases.length - done.length} case(s) returned no notes (agent skipped or failed)`)
return {
  ok: true,
  runDir: run.runDir,
  codeRev: run.codeRev || '',
  overall: run.overallLine || '',
  cases: cases.map((c) => ({ id: c.id, contextPass: c.contextPass, deliveryPass: c.deliveryPass, codes: c.codes })),
  notes: done
}
