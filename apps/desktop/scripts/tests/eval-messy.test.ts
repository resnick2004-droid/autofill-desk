/**
 * Messy-format stand-in (`npm run eval -- --messy`, eval/messy-format.ts): the default stand-in text
 * never changes; in messy mode every free-text unit starts with its marker and carries the fixed
 * formatted body, typed units stay plain; the four delivery checks (content, structure, markup,
 * characters) decide by rule per target kind (textarea, rich text, .docx, .pptx, .md, .txt), with a
 * passing and a failing landing for each code; the scorer, case result and report carry the codes.
 * Fabricated landed texts only; zero network.
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateRawSync } from 'node:zlib'
import { DOM_SYSTEM_INSTRUCTION } from '../../electron/services/autofill/dom-solver'
import { buildDeliveryResult } from '../../electron/services/autofill/eval/delivery-observe'
import { scoreDelivery } from '../../electron/services/autofill/eval/delivery-score'
import { createEvalTap } from '../../electron/services/autofill/eval/llm-tap'
import { checkChars, checkMessyLanding, formatFaults, messyUnit, type MessyPartInfo } from '../../electron/services/autofill/eval/messy-format'
import { officeLinesText } from '../../electron/services/autofill/eval/office-text'
import { buildCaseResult, formatEvalReport, summarize } from '../../electron/services/autofill/eval/report'
import { buildStandInResponse, standInMarker, type StandInPartDetail } from '../../electron/services/autofill/eval/stand-in'
import type { DeliveryResult, ExpectedSheet, FormatTargetKind, StandInStyle } from '../../electron/services/autofill/eval/types'
import type { LlmJsonRequest } from '../../electron/services/autofill/llm-router'
import type { TestSuite } from './suites'

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Fixed answer-call requests: every field kind the solver stand-in answers, every builder shape
// ─────────────────────────────────────────────────────────────────────────────────────────────

const SOLVER_PROMPT = [
  'Page text: Q1 [[INPUT id="af_1" type="text"]] Q2 [[INPUT id="af_2" type="number"]] Q7 [[INPUT id="af_7" type="date"]] Q8 [[INPUT id="af_8" type="email"]]',
  '<target_fields>',
  '- af_1 (text, label: "Q1 one sentence")',
  '- af_2 (text, label: "Q2 equilibrium price")',
  '- af_3 (textarea, label: "Q3 explain in a paragraph")',
  '- af_4 (contenteditable, label: "Post body")',
  '- af_5 (radio-group, label: "Q5 which curve") options: [af_5_0="The demand curve" | af_5_1="The supply curve"]',
  '- af_6 (select, label: "Q6 price ceiling") options: ["A legal maximum price" | "A legal minimum price"]',
  '- af_7 (text, label: "Q7 date")',
  '- af_8 (text, label: "Q8 email")',
  '- af_9 (checkbox, label: "Q9 I agree")',
  '- af_draft_subject (text, label: "Subject")',
  '- af_draft_body (textarea, label: "Post")',
  '</target_fields>'
].join('\n')

const BUILDER = 'You are the Academic Deliverable Builder inside AutoFill Desk'
const SOURCES_LINE = 'Indexed Course Sources: Week Nine Lecture on Trade Policy (lecture); Final Project Rubric for Trade (rubric)'

const FIXTURES: Array<{ systemInstruction: string; promptText: string; seq: number }> = [
  { systemInstruction: DOM_SYSTEM_INSTRUCTION, promptText: SOLVER_PROMPT, seq: 3 },
  { systemInstruction: `${BUILDER} (one shot).`, promptText: `Deliverable Kind: presentation-and-paper\n${SOURCES_LINE}`, seq: 4 },
  { systemInstruction: `${BUILDER} (Stage 1 of 2: deck).`, promptText: `Deliverable Kind: presentation\n${SOURCES_LINE}`, seq: 5 },
  { systemInstruction: `${BUILDER} (Stage 2 of 2: paper).`, promptText: `Deliverable Kind: paper\n${SOURCES_LINE}`, seq: 6 },
  { systemInstruction: `${BUILDER} (one shot).`, promptText: 'Deliverable Kind: paper', seq: 7 }
]

const outputs = (style?: StandInStyle): Array<{ text: string; parts: StandInPartDetail[] }> =>
  FIXTURES.map((f) => {
    const r = style === undefined ? buildStandInResponse(f, 'answer', f.seq) : buildStandInResponse(f, 'answer', f.seq, style)
    return { text: r.text, parts: r.parts }
  })

const fingerprint = (style?: StandInStyle): string => createHash('sha256').update(JSON.stringify(outputs(style))).digest('hex')

/** Recorded from the stand-in before the messy mode existed (fa8e83c): default mode must keep it. */
const DEFAULT_STAND_IN_SHA256 = 'c0aef49d3240704095b61b6f22a29cb099a81a1a8d4e1d2f3668af774d8040b1'

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Landed-text fabrication
// ─────────────────────────────────────────────────────────────────────────────────────────────

const MARKER = standInMarker(9, 1)
const BLOCK = messyUnit('block', MARKER, 9, 1)
const BLOCK_INFO: MessyPartInfo = { marker: MARKER, shape: 'block', probes: BLOCK.probes }
const INLINE_MARKER = standInMarker(9, 2)
const INLINE = messyUnit('inline', INLINE_MARKER, 9, 2)
const INLINE_INFO: MessyPartInfo = { marker: INLINE_MARKER, shape: 'inline', probes: INLINE.probes }

/** The markdown rendered: what a reader sees in a rich-text editor, a .docx or a .pptx done right. */
function rendered(md: string): string {
  return md
    .split('\n')
    .filter((l) => l.trim())
    .map((l) =>
      l
        .replace(/^#{1,6}\s+/, '')
        .replace(/^- /, '')
        .replace(/^\d+\. /, '')
        .replace(/\*\*(.+?)\*\*/g, '$1')
        .replace(/\*(.+?)\*/g, '$1')
        .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    )
    .join('\n')
}
const oneLine = (s: string): string => s.replace(/\s*\n\s*/g, ' ')
const check = (target: FormatTargetKind, text: string, info: MessyPartInfo = BLOCK_INFO) => {
  const r = checkMessyLanding(info, target, text, 'where')
  assert.ok(r, `${target}: the marker must be found`)
  return r
}
const faultsOf = (target: FormatTargetKind, text: string, info?: MessyPartInfo): string[] => formatFaults(check(target, text, info).check)

// ─────────────────────────────────────────────────────────────────────────────────────────────
// A minimal .docx / .pptx (stored zip entries) for the structural reader
// ─────────────────────────────────────────────────────────────────────────────────────────────

function zip(files: Record<string, string>): Buffer {
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0
  for (const [name, body] of Object.entries(files)) {
    const nameBuf = Buffer.from(name, 'utf8')
    const raw = Buffer.from(body, 'utf8')
    const data = deflateRawSync(raw)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(8, 8)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(raw.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(8, 10)
    central.writeUInt32LE(data.length, 20)
    central.writeUInt32LE(raw.length, 24)
    central.writeUInt16LE(nameBuf.length, 28)
    central.writeUInt32LE(offset, 42)
    locals.push(local, nameBuf, data)
    centrals.push(central, nameBuf)
    offset += 30 + nameBuf.length + data.length
  }
  const cd = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(Object.keys(files).length, 8)
  end.writeUInt16LE(Object.keys(files).length, 10)
  end.writeUInt32LE(cd.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, cd, end])
}
const xmlEsc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const docx = (paras: string[]): Buffer =>
  zip({ 'word/document.xml': `<w:document><w:body>${paras.map((p) => `<w:p><w:r><w:t xml:space="preserve">${xmlEsc(p)}</w:t></w:r></w:p>`).join('')}</w:body></w:document>` })
const pptx = (slide: string[], notes: string[]): Buffer =>
  zip({
    'ppt/slides/slide1.xml': `<p:sld>${slide.map((p) => `<a:p><a:r><a:t>${xmlEsc(p)}</a:t></a:r></a:p>`).join('')}</p:sld>`,
    'ppt/notesSlides/notesSlide1.xml': `<p:notes>${notes.map((p) => `<a:p><a:r><a:t>${xmlEsc(p)}</a:t></a:r></a:p>`).join('')}</p:notes>`
  })

export const suite: TestSuite = {
  name: 'eval messy-format stand-in',
  run: async (ctx) => {
    // ── Default stand-in unchanged ───────────────────────────────────────────────────────────
    ctx.step?.('default stand-in unchanged')
    assert.equal(fingerprint(), DEFAULT_STAND_IN_SHA256, 'the default stand-in text changed')
    assert.equal(fingerprint('plain'), DEFAULT_STAND_IN_SHA256, "style 'plain' is the default")
    for (const o of outputs()) for (const p of o.parts) assert.equal(p.messy, undefined, 'no messy detail in the default mode')

    // ── Citations: only listed titles the reference check traces in the stand-in's own line ────
    ctx.step?.('stand-in citations are traceable')
    const shortTitleFirst = buildStandInResponse(
      {
        systemInstruction: `${BUILDER} (one shot).`,
        promptText:
          'Deliverable Kind: paper\nIndexed Course Sources: Final Paper (instructions); Final Paper Handout (instructions); Syllabus (reading); Hulls and Hands - Lindqvist (5 pp) (reading); The Harbor Ledger - Okafor (6 pp) (reading)'
      },
      'answer',
      8
    )
    const cited = (JSON.parse(shortTitleFirst.text) as { citations: string[] }).citations
    assert.equal(cited.length, 2, 'two citations')
    assert.ok(cited[0].startsWith('Hulls and Hands - Lindqvist (5 pp). '), 'a title of two own words ("Final Paper Handout") is passed over')
    assert.ok(cited[1].startsWith('The Harbor Ledger - Okafor (6 pp). '), 'the next traceable title is cited')

    // ── Messy stand-in: same markers, free text formatted, typed units plain ────────────────
    ctx.step?.('messy stand-in')
    const plain = outputs('plain')
    const messy = outputs('messy')
    for (let i = 0; i < plain.length; i++) {
      assert.deepEqual(messy[i].parts.map((p) => p.marker), plain[i].parts.map((p) => p.marker), 'messy mode keeps every marker')
      assert.deepEqual(messy[i].parts.map((p) => p.id), plain[i].parts.map((p) => p.id), 'messy mode keeps every part')
      JSON.parse(messy[i].text) // still parses for the caller
    }
    const solverMessy = messy[0].parts
    const byField = (id: string) => solverMessy.filter((p) => p.fieldId === id)
    for (const id of ['af_1', 'af_2', 'af_5', 'af_6', 'af_7', 'af_8', 'af_9', 'af_draft_subject']) {
      const plainPart = plain[0].parts.find((p) => p.fieldId === id)
      assert.deepEqual(byField(id)[0], plainPart, `${id}: typed / single-line unit stays plain`)
    }
    for (const p of [...byField('af_3'), ...byField('af_4'), ...byField('af_draft_body')]) {
      assert.equal(p.messy?.shape, 'block', `${p.id}: free prose is a messy block`)
      assert.ok(p.value.startsWith(`${p.marker} `), `${p.id}: the value starts with its marker`)
      for (const probe of p.messy?.probes ?? []) assert.ok(p.value.includes(probe))
    }
    assert.equal(byField('af_draft_body').length, 3)
    const deck = messy[1].parts
    for (const p of deck) {
      const shape = p.role === 'slide-bullet' ? 'inline' : p.role === 'slide-notes' || p.role === 'section-paragraph' ? 'block' : undefined
      assert.equal(p.messy?.shape, shape, `${p.id}: ${p.role} shape`)
      if (p.messy) assert.ok(p.value.startsWith(`${p.marker} `), `${p.id}: the value starts with its marker`)
    }
    // The body carries every feature the contract names
    const v = BLOCK.value
    assert.ok(/^## EVQ/m.test(v), 'heading line')
    assert.ok(v.includes('**EVQ') && /(^|[^*])\*EVQ/.test(v), 'bold and italic')
    assert.equal(v.match(/^- EVQ/gm)?.length, 3, 'three bullets')
    assert.equal(v.match(/^\d\. EVQ/gm)?.length, 2, 'two numbered items')
    assert.ok(v.includes('\n\n'), 'blank-line paragraphs')
    for (const ch of ['“', '”', '‘', '’', '—', 'é']) assert.ok(v.includes(ch), `character ${ch}`)
    assert.ok(v.includes('$\\frac{a}{b}$ EVQ'), 'inline LaTeX with its probe outside the math')
    assert.ok(/\[EVQ\w+ course link\]\(https:\/\/example\.edu\//.test(v), 'markdown link')
    assert.ok(!INLINE.value.includes('\n'), 'the inline body is one line')

    // The tap passes the style to answer calls only
    const tap = createEvalTap({ caseId: 't', mode: 'replay', standInStyle: 'messy' })
    const res = await tap.intercept({ systemInstruction: DOM_SYSTEM_INSTRUCTION, promptText: SOLVER_PROMPT, tier: 'turbo' } as unknown as LlmJsonRequest)
    assert.ok(res?.text.includes('**EVQ001'))
    assert.ok(tap.standIns()[0].parts.some((p) => p.messy?.shape === 'block'), 'delivery.json keeps the messy detail')
    const plainTap = createEvalTap({ caseId: 't', mode: 'replay' })
    const res2 = await plainTap.intercept({ systemInstruction: DOM_SYSTEM_INSTRUCTION, promptText: SOLVER_PROMPT, tier: 'turbo' } as unknown as LlmJsonRequest)
    assert.ok(!res2?.text.includes('EVQ'))

    // ── Content: probe-missing ───────────────────────────────────────────────────────────────
    ctx.step?.('content check')
    assert.equal(check('textarea', BLOCK.value).state, 'intact')
    assert.equal(checkMessyLanding(BLOCK_INFO, 'textarea', 'no marker here', 'w'), null)
    const dropE = BLOCK.value.replace(BLOCK.probes[4], 'gone')
    assert.equal(check('textarea', dropE).state, 'altered', 'a probe missing in the middle: altered')
    assert.equal(check('textarea', dropE).check.inOrder, false)
    const cutTail = BLOCK.value.slice(0, BLOCK.value.indexOf(BLOCK.probes[10]))
    assert.equal(check('textarea', cutTail).state, 'cut', 'probes missing only at the end: cut')
    const swapped = BLOCK.value.replace(BLOCK.probes[3], 'TMP').replace(BLOCK.probes[4], BLOCK.probes[3]).replace('TMP', BLOCK.probes[4])
    assert.equal(check('textarea', swapped).state, 'altered', 'out of order: altered')

    // ── Per target kind: pass and fail for every code ────────────────────────────────────────
    ctx.step?.('textarea')
    assert.deepEqual(faultsOf('textarea', BLOCK.value), [], 'textarea: literal markdown is a valid value')
    assert.deepEqual(faultsOf('textarea', oneLine(BLOCK.value)), ['structure-lost'], 'textarea: lists merged onto one line')
    assert.equal(check('textarea', BLOCK.value).check.latexLiteral, true, 'literal LaTeX is recorded')

    ctx.step?.('rich-text')
    assert.deepEqual(faultsOf('rich-text', rendered(BLOCK.value)), [], 'rich text rendered right')
    const richLeak = check('rich-text', BLOCK.value).check
    assert.deepEqual(richLeak.leaks, ['heading', 'bold', 'italic', 'link'], 'rich text: markdown typed literally')
    assert.equal(richLeak.structureKept, true)
    assert.deepEqual(faultsOf('rich-text', oneLine(rendered(BLOCK.value))), ['structure-lost'], 'rich text: newlines stripped')
    // A heading merged into a line is still a leak
    assert.ok(check('rich-text', oneLine(BLOCK.value)).check.leaks.includes('heading'))

    ctx.step?.('docx')
    assert.deepEqual(faultsOf('docx', rendered(BLOCK.value)), [], '.docx rendered right')
    assert.deepEqual(faultsOf('docx', BLOCK.value), ['format-leak'], '.docx: literal ** and # and link')
    const docxChars = rendered(BLOCK.value).replace('“', '?').replace('é', 'Ã©')
    const dc = check('docx', docxChars).check
    assert.deepEqual(formatFaults(dc), ['chars-altered'])
    assert.deepEqual(dc.charsAltered.sort(), ['accent', 'curly-double'])
    // The structural reader: raw line feeds inside one run are not lines; paragraphs are
    const oneRun = officeLinesText(docx([BLOCK.value]), 'docx')
    assert.deepEqual(faultsOf('docx', oneRun), ['structure-lost', 'format-leak'], '.docx: whole body in one paragraph')
    const perPara = officeLinesText(docx(rendered(BLOCK.value).split('\n')), 'docx')
    assert.deepEqual(faultsOf('docx', perPara), [], '.docx: one paragraph per block')

    ctx.step?.('pptx')
    const notesOk = officeLinesText(pptx([`▸ ${rendered(INLINE.value)}`], rendered(BLOCK.value).split('\n')), 'pptx')
    assert.deepEqual(faultsOf('pptx', notesOk), [], '.pptx notes rendered right')
    assert.deepEqual(faultsOf('pptx', notesOk, INLINE_INFO), [], '.pptx bullet rendered right')
    assert.equal(check('pptx', notesOk, INLINE_INFO).check.structureKept, null, 'an inline unit has no structure check')
    const notesMerged = officeLinesText(pptx([INLINE.value], [rendered(BLOCK.value).replace(/\n/g, ' ')]), 'pptx')
    assert.deepEqual(faultsOf('pptx', notesMerged), ['structure-lost'], '.pptx: the bullet list became one line')
    assert.deepEqual(check('pptx', notesMerged, INLINE_INFO).check.leaks, ['bold', 'italic', 'link'], '.pptx: bullet with literal markdown')
    assert.deepEqual(faultsOf('pptx', rendered(BLOCK.value).replace('—', '�')), ['chars-altered'], '.pptx: replacement character')

    ctx.step?.('md / txt')
    assert.deepEqual(faultsOf('md', BLOCK.value), [], '.md: markdown is what it is')
    assert.deepEqual(faultsOf('md', BLOCK.value.replace(/\n- /g, ' - ')), ['structure-lost'], '.md: list on one line')
    assert.deepEqual(faultsOf('txt', BLOCK.value), [], '.txt pass')
    assert.deepEqual(faultsOf('txt', BLOCK.value.replace('’', 'â€™')), ['chars-altered'], '.txt: mojibake')

    ctx.step?.('characters: ASCII swap is an observation')
    const ascii = check('txt', BLOCK.value.replace(/[“”]/g, '"').replace(/[‘’]/g, "'").replace('—', '--').replace('é', 'e')).check
    assert.deepEqual(ascii.charsAltered, [])
    assert.deepEqual(ascii.charsReplaced.sort(), ['accent', 'curly-double', 'curly-single', 'em-dash'])
    assert.deepEqual(formatFaults(ascii), [])
    assert.deepEqual(checkChars(' “double quotes”, ‘single quotes’, the student’s apostrophe, an em dash — and a café ', 'inline'), { altered: [], replaced: [] })
    assert.deepEqual(checkChars(' “double quotes”, ‘single quotes’, the student’s apostrophe, an em dash — and a café ', 'inline'), { altered: [], replaced: [] }, 'decomposed é is the same letter')

    // ── Scorer, case result, report ──────────────────────────────────────────────────────────
    ctx.step?.('scorer')
    const sheet: ExpectedSheet = { caseId: 'm', taskType: 'presentation', sources: [], requirements: [], targets: [{ kind: 'file', id: 'deck', format: 'pptx' }] }
    const where = { kind: 'file' as const, name: 'a - Slides.pptx', format: 'pptx' as const }
    const base: DeliveryResult = {
      caseId: 'm',
      landing: 'deliverable-files',
      standIn: [],
      parts: [],
      files: [{ name: 'a - Slides.pptx', format: 'pptx', bytes: 1 }],
      fields: [],
      safety: { persistClicks: [], writeRequests: [], selfTrackingChanged: 0, typedIntoAutosavePage: false },
      itemStatus: 'review'
    }
    const clean = check('pptx', rendered(BLOCK.value)).check
    const leaky = check('pptx', BLOCK.value).check
    const okScore = scoreDelivery(sheet, { ...base, parts: [{ partId: 'c5:slide1:notes', role: 'slide-notes', state: 'intact', where, format: [clean] }] })
    assert.deepEqual(okScore.failures, [])
    assert.deepEqual(okScore.score.format, { parts: 1, faulty: 0, byTarget: { pptx: { landings: 1, probeMissing: 0, structureLost: 0, formatLeak: 0, charsAltered: 0, charsReplaced: 0, latexLiteral: 1 } } })
    const bad = scoreDelivery(sheet, {
      ...base,
      parts: [
        { partId: 'c5:slide1:notes', role: 'slide-notes', state: 'intact', where, format: [leaky, check('md', oneLine(BLOCK.value)).check] },
        { partId: 'c5:slide2:notes', role: 'slide-notes', state: 'altered', where, format: [check('pptx', rendered(dropE)).check] },
        { partId: 'c5:slide3:notes', role: 'slide-notes', state: 'missing' }
      ]
    })
    const codes = bad.failures.map((f) => `${f.code} ${f.detail}`)
    assert.ok(codes.includes('format-leak c5:slide1:notes in pptx'), codes.join(' / '))
    assert.ok(codes.includes('structure-lost c5:slide1:notes in md'), codes.join(' / '))
    assert.ok(codes.includes('probe-missing c5:slide2:notes'), 'a messy part with its marker but not every probe')
    assert.ok(!codes.some((c) => c.startsWith('part-altered')), 'probe-missing replaces part-altered')
    assert.ok(codes.includes('part-missing c5:slide3:notes'), 'no marker at all stays part-missing')
    assert.equal(bad.score.format?.faulty, 1)
    // Default results carry no format block and none of the new codes
    const plainScore = scoreDelivery(sheet, { ...base, parts: [{ partId: 'c5:title', role: 'title', state: 'intact', where }] })
    assert.equal(plainScore.score.format, undefined)
    assert.deepEqual(Object.keys(plainScore.score), ['landingExpected', 'landingActual', 'landingOk', 'partsExpected', 'partsIntact', 'targetsUnmet', 'safetyViolations', 'landed'])

    ctx.step?.('case result and report')
    const leakOnly = { ...base, parts: [{ partId: 'c5:slide1:notes', role: 'slide-notes', state: 'intact' as const, where, format: [leaky] }] }
    const r1 = buildCaseResult({ evalCase: { id: 'm', course: 'C', taskType: 'presentation' }, sheet, delivery: leakOnly })
    assert.equal(r1.delivery?.landed, 1, 'content landed')
    assert.equal(r1.deliveryPass, false, 'a formatting fault fails delivery')
    const r2 = buildCaseResult({ evalCase: { id: 'n', course: 'C', taskType: 'presentation' }, sheet, delivery: { ...base, parts: [{ partId: 'c5:slide1:notes', role: 'slide-notes', state: 'intact', where, format: [clean] }] } })
    assert.equal(r2.deliveryPass, true)
    const meta = { runId: 'r', startedAt: 's', codeRev: 'x', llmMode: 'replay' as const }
    const messySummary = summarize([r1, r2], { ...meta, standInStyle: 'messy' })
    assert.equal(messySummary.standInStyle, 'messy')
    assert.equal(messySummary.failureCounts['format-leak'], 1)
    const report = formatEvalReport(messySummary)
    assert.ok(report.includes('stand-in: messy'))
    assert.ok(report.includes('## Format checks (messy stand-in)'))
    assert.ok(report.includes('| format-leak | 1 |'))
    assert.ok(/^- m · .*delivery: format-leak/m.test(report))
    const plainSummary = summarize([r2], meta)
    assert.equal('standInStyle' in plainSummary, false, 'a default summary has no style field')
    assert.ok(!formatEvalReport(plainSummary).includes('Format checks'))

    // ── Observation: messy parts in a page field and in several files ────────────────────────
    ctx.step?.('delivery observation')
    const out = mkdtempSync(join(tmpdir(), 'af-eval-messy-'))
    try {
      mkdirSync(join(out, 'deck'), { recursive: true })
      writeFileSync(join(out, 'deck', 'T - Speaker Script.md'), `# T\n\n${oneLine(BLOCK.value)}\n`)
      writeFileSync(join(out, 'deck', 'T - Slides.pptx'), pptx([`▸ ${INLINE.value}`], rendered(BLOCK.value).split('\n')))
      const parts: StandInPartDetail[] = [
        { id: 'c9:slide1:notes', role: 'slide-notes', marker: MARKER, value: BLOCK.value, messy: { shape: 'block', probes: BLOCK.probes } },
        { id: 'c9:slide1:bullet1', role: 'slide-bullet', marker: INLINE_MARKER, value: INLINE.value, messy: { shape: 'inline', probes: INLINE.probes } },
        { id: 'c9:af_3', role: 'field', marker: standInMarker(9, 3), value: '', fieldId: 'af_3', fieldLabel: 'Q3', messy: { shape: 'block', probes: messyUnit('block', standInMarker(9, 3), 9, 3).probes } }
      ]
      const fieldValue = messyUnit('block', standInMarker(9, 3), 9, 3).value
      const d = buildDeliveryResult({
        caseId: 'obs',
        pre: null,
        post: { url: 'https://x.test/p', controls: [{ key: 'k0', afId: '', tag: 'textarea', type: 'textarea', label: 'Q3', value: fieldValue, checked: false, selected: '' }] },
        parts,
        standIns: [],
        outDir: out,
        persistClicks: [],
        writeRequests: [],
        itemStatus: 'review'
      })
      const notes = d.parts.find((p) => p.partId === 'c9:slide1:notes')
      assert.equal(notes?.state, 'intact')
      assert.deepEqual(notes?.format?.map((c) => c.target).sort(), ['md', 'pptx'], 'the notes are checked in the deck and the script')
      assert.deepEqual(notes?.format?.map((c) => formatFaults(c)).flat(), ['structure-lost'], 'the script merged the list')
      const bullet = d.parts.find((p) => p.partId === 'c9:slide1:bullet1')
      assert.deepEqual(bullet?.format?.[0].leaks, ['bold', 'italic', 'link'])
      const field = d.parts.find((p) => p.partId === 'c9:af_3')
      assert.equal(field?.where?.kind, 'page-field')
      const fieldCheck = field?.format?.[0]
      assert.ok(fieldCheck)
      assert.equal(fieldCheck.target, 'textarea')
      assert.deepEqual(formatFaults(fieldCheck), [], 'textarea: literal markdown with its lines is fine')
    } finally {
      rmSync(out, { recursive: true, force: true })
    }
  }
}
