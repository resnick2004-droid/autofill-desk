/**
 * The tester kit's two pages (NOT-38 part rehearsal; the captain's tester sessions): the one-page
 * task sheet a tester follows and the form the captain fills in per tester. Pure text builders, so
 * a test can read what the captain's saved files say.
 */

export interface SheetStep {
  /** What the tester does, in the words the app shows */
  do: string
  /** What they should see, so they know they are done */
  see: string
}

/** The tester's six steps, in order. Times and stuck-points are asked in the form, one row each. */
export const SHEET_STEPS: SheetStep[] = [
  { do: 'The app opens already connected to a practice school and signed in as an invented student. Connect the AI: press “Open the free key page”, make a free key, paste it into the app and press “Test the key”.', see: 'The app says “It works.”' },
  { do: 'Press “Find my classes”, keep the classes ticked and press “Use these classes”.', see: 'A list of homework appears.' },
  { do: 'On Homework, start these three on “Review first”: the ECON 101 Week 1 discussion, the ECON 101 Quiz 1 and the SOC 201 Paper 1.', see: 'Each one finishes and moves to “Ready to check”.' },
  { do: 'Open each result and read it the way you would before handing it in. Note how long you read each one, and whether you would hand it in.', see: 'You can say yes, no or “after changes” for each.' },
  { do: 'Open Study, choose a course and press the Practise button. Answer the questions.', see: 'You see your score and what to review.' },
  { do: 'Open the SOC 201 Week 2 discussion, choose “Submit for me”, start it and confirm.', see: 'The post appears in the practice school; the app says it was handed in.' }
]

const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string)

export function taskSheetHtml(): string {
  const steps = SHEET_STEPS.map((s, i) => `<li><b>${esc(s.do)}</b><br><span>You should see: ${esc(s.see)}</span></li>`).join('\n')
  return `<!doctype html><html lang="en"><meta charset="utf-8"><title>AutoFill Desk: your task sheet</title>
<style>
@page { size: letter; margin: 0.6in }
body { font: 13px/1.4 -apple-system, system-ui, sans-serif; max-width: 7in; margin: 0 auto; padding: 16px; color: #1b1f24 }
h1 { font-size: 20px; margin: 0 0 4px } p { margin: 4px 0 } ol { padding-left: 20px } li { margin: 0 0 9px } li span { color: #4a5560 }
.box { border: 1px solid #c8d0d8; border-radius: 6px; padding: 8px 10px; margin: 10px 0 }
</style>
<h1>Try AutoFill Desk for the first time</h1>
<p>You are a new student. The school here is a practice school with an invented student, so nothing you do reaches a real school. Nobody is testing you: if something is confusing, that is the app’s fault, and we want to hear it.</p>
<div class="box">Say out loud what you are thinking. If you get stuck for about a minute, say so and keep going; the person with you writes it down.</div>
<ol>
${steps}
</ol>
<p><b>When you finish:</b> tell the person with you what you liked, what you would change and whether you would use this for real homework.</p>
</html>
`
}

export interface TesterRecord {
  tester: string
  date: string
  /** One row per step of the sheet */
  steps: Array<{ minutes: string; stuck: string; unclear: string }>
  /** One row per result the tester read */
  results: Array<{ name: string; readMinutes: string; handIn: string }>
  notes: string
}

export const RESULT_ROWS = ['ECON 101 Week 1 discussion', 'ECON 101 Quiz 1', 'SOC 201 Paper 1']

export function emptyRecord(tester: string, date: string): TesterRecord {
  return {
    tester,
    date,
    steps: SHEET_STEPS.map(() => ({ minutes: '', stuck: '', unclear: '' })),
    results: RESULT_ROWS.map((name) => ({ name, readMinutes: '', handIn: '' })),
    notes: ''
  }
}

/** A tester's name as a file name: letters, digits, spaces, dashes; never a path. */
export function safeName(raw: string): string {
  const n = raw.normalize('NFC').replace(/[^\p{L}\p{N} _-]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 60)
  return n || 'Tester'
}

/** The saved form as a plain text file the captain can open anywhere. */
export function recordMarkdown(r: TesterRecord): string {
  const num = (s: string): number | null => (s.trim() !== '' && Number.isFinite(Number(s)) ? Number(s) : null)
  const stepMinutes = r.steps.map((s) => num(s.minutes))
  const total = stepMinutes.reduce<number>((a, b) => a + (b ?? 0), 0)
  const lines = [`# AutoFill Desk tester session: ${r.tester}`, `Date: ${r.date}`, '', '## Steps', '', '| # | Step | Minutes | Got stuck | Unclear words |', '|---|---|---|---|---|']
  SHEET_STEPS.forEach((s, i) => {
    const row = r.steps[i] ?? { minutes: '', stuck: '', unclear: '' }
    lines.push(`| ${i + 1} | ${s.do.split('.')[0].replace(/\|/g, '/')} | ${row.minutes} | ${row.stuck.replace(/\|/g, '/')} | ${row.unclear.replace(/\|/g, '/')} |`)
  })
  lines.push('', `Total step time: ${total} minutes`, '', '## Results read before handing in', '', '| Result | Minutes reading | Would hand it in |', '|---|---|---|')
  for (const x of r.results) lines.push(`| ${x.name} | ${x.readMinutes} | ${x.handIn} |`)
  const reads = r.results.map((x) => num(x.readMinutes)).filter((n): n is number => n !== null)
  if (reads.length) lines.push('', `Average reading time: ${(reads.reduce((a, b) => a + b, 0) / reads.length).toFixed(1)} minutes`)
  lines.push('', '## Notes', '', r.notes || '(none)', '')
  return lines.join('\n')
}

/** The form page: the captain's fields, saving to the kit's local address after every change. */
export function formHtml(tester: string, date: string): string {
  const stepRows = SHEET_STEPS.map(
    (s, i) => `<tr><td>${i + 1}</td><td>${esc(s.do.split('.')[0])}</td>
<td><input data-k="steps.${i}.minutes" size="4" inputmode="decimal"></td>
<td><input data-k="steps.${i}.stuck" size="26"></td>
<td><input data-k="steps.${i}.unclear" size="22"></td></tr>`
  ).join('\n')
  const resultRows = RESULT_ROWS.map(
    (n, i) => `<tr><td>${esc(n)}<input type="hidden" data-k="results.${i}.name" value="${esc(n)}"></td>
<td><input data-k="results.${i}.readMinutes" size="4" inputmode="decimal"></td>
<td><select data-k="results.${i}.handIn"><option value=""></option><option>Yes</option><option>After changes</option><option>No</option></select></td></tr>`
  ).join('\n')
  return `<!doctype html><html lang="en"><meta charset="utf-8"><title>Tester form: ${esc(tester)}</title>
<style>
body { font: 14px/1.4 -apple-system, system-ui, sans-serif; max-width: 900px; margin: 24px auto; padding: 0 16px; color: #1b1f24 }
table { border-collapse: collapse; width: 100% } th, td { border: 1px solid #d3d9df; padding: 6px 8px; text-align: left; vertical-align: top }
input, select, textarea { font: inherit } textarea { width: 100%; min-height: 90px } #saved { color: #2a7a3b; margin-left: 12px }
</style>
<h1>Tester: ${esc(tester)}</h1><p>${esc(date)}. Your answers save by themselves into your “AutoFill tester sessions” folder.<span id="saved"></span></p>
<h2>Steps</h2>
<table><tr><th>#</th><th>Step</th><th>Minutes</th><th>Where they got stuck</th><th>Words they did not understand</th></tr>
${stepRows}
</table>
<h2>Results: time spent reading before they would hand it in</h2>
<table><tr><th>Result</th><th>Minutes reading</th><th>Would they hand it in?</th></tr>
${resultRows}
</table>
<h2>Notes</h2><textarea data-k="notes"></textarea>
<script>
const rec = { tester: ${JSON.stringify(tester)}, date: ${JSON.stringify(date)}, steps: ${JSON.stringify(SHEET_STEPS.map(() => ({ minutes: '', stuck: '', unclear: '' })))}, results: ${JSON.stringify(RESULT_ROWS.map((name) => ({ name, readMinutes: '', handIn: '' })))}, notes: '' };
function setPath(k, v) { const p = k.split('.'); let o = rec; for (let i = 0; i < p.length - 1; i++) o = o[p[i]]; o[p[p.length - 1]] = v; }
function getPath(k) { return k.split('.').reduce((o, x) => o[x], rec); }
let timer = 0;
async function save() { const r = await fetch('/save', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(rec) }); document.getElementById('saved').textContent = r.ok ? ' Saved.' : ' Not saved: is the kit still running?'; }
fetch('/record').then((r) => r.json()).then((saved) => { if (saved && saved.steps) Object.assign(rec, saved); document.querySelectorAll('[data-k]').forEach((e) => { const v = getPath(e.dataset.k); if (e.type !== 'hidden') e.value = v; }); });
document.querySelectorAll('[data-k]').forEach((e) => e.addEventListener('input', () => { setPath(e.dataset.k, e.value); clearTimeout(timer); timer = setTimeout(save, 500); }));
</script></html>
`
}
