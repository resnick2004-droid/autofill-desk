/**
 * Stated format (plan B9, portal/deliver/stated-format.ts + file-format-check.ts): the format an
 * instructor states (double spaced, 12 pt, 3–4 pages, PDF) is read once as structure, applied to the
 * Word file, turned into the writer's length target and checked on the built file; a file type the
 * app does not build becomes a `convert-file` student step. Nothing stated = today's file, byte for
 * byte. Zero network: model calls go through an in-process interceptor.
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inflateRawSync } from 'node:zlib'
import type { PortalDeliverableSummary } from '@copilot/shared'
import { validateExpectedSheet } from '../../electron/services/autofill/eval/case-files'
import { observeDocxLayout } from '../../electron/services/autofill/eval/delivery-observe'
import { scoreDelivery, statedFormatFaults } from '../../electron/services/autofill/eval/delivery-score'
import { classifyLlmCall, createEvalTap, DEFAULT_RECORD_PURPOSES } from '../../electron/services/autofill/eval/llm-tap'
import type { DeliveryResult, ExpectedSheet } from '../../electron/services/autofill/eval/types'
import { setLlmInterceptor, type LlmJsonRequest } from '../../electron/services/autofill/llm-router'
import { listZipEntries } from '../../electron/services/autofill/portal/documents/document-extractor'
import {
  buildDocxBuffer,
  buildPptxBuffer,
  withStatedFormat,
  type DeliverableBlueprint
} from '../../electron/services/autofill/portal/deliver/deliverable-engine'
import {
  checkDeliverableFormat,
  checkDocxAgainstFormat,
  checkSlidesAgainstFormat,
  isMonospaceFace,
  readDocxLayout,
  readPptxSlideCount
} from '../../electron/services/autofill/portal/deliver/file-format-check'
import { applySpecCoverage, checkSpecCoverage, type SpecPlan, type SpecRequirement } from '../../electron/services/autofill/portal/deliver/spec-coverage'
import {
  buildStatedFormatBlock,
  buildStatedFormatPrompt,
  describeStatedFormat,
  docxLayoutFor,
  extractStatedFormat,
  isNothingStated,
  lengthTargetFor,
  normalizeStatedFormat,
  pageLayoutFor,
  pageWindow,
  STATED_FORMAT_SYSTEM,
  statedFormatLines,
  wordsPerPage,
  type StatedFormat
} from '../../electron/services/autofill/portal/deliver/stated-format'
import type { TestSuite } from './suites'

// ── Fixtures ────────────────────────────────────────────────────────────────────────────────────

const PAPER_BP = {
  title: 'Trade Policy for a Small Open Economy',
  subtitle: 'ECON 210',
  kind: 'paper',
  slides: [],
  sections: [
    { heading: 'Introduction', paragraphs: ['A tariff raises the **domestic price** of imported steel.', 'Second paragraph with a list:\n\n- one\n- two\n- three'] },
    { heading: 'Analysis', paragraphs: ['• talking point bullet', 'Plain paragraph with *italic* and a [link](https://example.org).'] }
  ],
  citations: ['Krugman, P. (2018). International Economics. Pearson.', '- Smith, A. (1776). The Wealth of Nations.'],
  humanStepsRemaining: ['Upload the paper.']
} as unknown as DeliverableBlueprint

const DECK_BP = {
  title: 'Tariffs and Quotas',
  subtitle: 'ECON 210',
  kind: 'presentation',
  slides: [
    { heading: 'How a tariff works', bullets: ['Raises the domestic price', 'Cuts imports'], speakerNotes: 'Notes one.', layout: 'bullets', kicker: 'MECHANISM' },
    { heading: 'Tariff vs quota', bullets: ['Revenue', 'Rents'], rightColumn: ['Quota rents', 'License holders'], speakerNotes: 'Notes two.', layout: 'two-column', leftHeading: 'Tariff', rightHeading: 'Quota' }
  ],
  sections: [],
  citations: ['Krugman, P. (2018). International Economics. Pearson.'],
  humanStepsRemaining: []
} as unknown as DeliverableBlueprint

/** A paper with a heading and a list inside the text, and inline code (which keeps its own face). */
const RICH_PAPER_BP = {
  ...PAPER_BP,
  sections: [
    ...(PAPER_BP as unknown as { sections: unknown[] }).sections,
    { heading: 'Method', paragraphs: ['### A heading inside the text\n\nThe model is run with `solve(x)` on each year.\n\n1. first step\n2. second step'] }
  ]
} as unknown as DeliverableBlueprint

/**
 * Content hashes of today's files (inflated zip entries, date stubbed), taken before the stated
 * format existed: nothing stated must build exactly these.
 */
const BASELINE = {
  docxPaper: 'f21186a5f1965422a75302266f68ef16672c1a13abba818515ad09ba14f9e226',
  docxDeck: 'f96871cb846c2fc220211ef538faca394cdda624841a4602e192e2f2fa83d8a5',
  pptxDeck: '710a9ef172bc986f8b3368c24b5dab7f7e338a694ba93c604212d6f4454fea87'
}

function contentHash(b: Buffer): string {
  const hash = createHash('sha256')
  for (const e of listZipEntries(b)) {
    const at = e.localHeaderOffset
    const start = at + 30 + b.readUInt16LE(at + 26) + b.readUInt16LE(at + 28)
    hash.update(e.name)
    hash.update('\u0000')
    hash.update(inflateRawSync(b.subarray(start, start + e.compressedSize)))
    hash.update('\u0000')
  }
  return hash.digest('hex')
}

function zipEntry(b: Buffer, name: string): string {
  const e = listZipEntries(b).find((x) => x.name === name)
  assert.ok(e, `${name} in the file`)
  const at = e.localHeaderOffset
  const start = at + 30 + b.readUInt16LE(at + 26) + b.readUInt16LE(at + 28)
  return inflateRawSync(b.subarray(start, start + e.compressedSize)).toString('utf8')
}

/** Runs `fn` with the date label fixed (the Word file carries today's date). */
function withFixedDate<T>(fn: () => T): T {
  const orig = Date.prototype.toLocaleDateString
  Date.prototype.toLocaleDateString = function () {
    return 'January 2, 2030'
  }
  try {
    return fn()
  } finally {
    Date.prototype.toLocaleDateString = orig
  }
}

/** The econ paper's statement: 3–4 pages, double spaced, 12 pt Times New Roman, 1 in margins, PDF. */
const PAPER_FORMAT: StatedFormat = {
  lineSpacing: { min: 2, max: 2 },
  fontSizePt: { min: 12, max: 12 },
  fontFamily: ['Times New Roman'],
  marginsIn: { min: 1, max: 1 },
  pages: { min: 3, max: 4 },
  fileType: 'pdf',
  from: { 'line-spacing': ['R4'], 'font-size': ['R4'], 'font-family': ['R4'], margins: ['R4'], pages: ['R3'], 'file-type': ['R5'] }
}

const PAPER_REQS: SpecRequirement[] = [
  { id: 'R1', text: 'Explain how a tariff changes the domestic price', kind: 'content' },
  { id: 'R2', text: 'Discuss who gains and who loses', kind: 'content' },
  { id: 'R3', text: 'The paper must be 3-4 pages long', kind: 'format' },
  { id: 'R4', text: 'Double spaced, 12 point Times New Roman, 1 inch margins', kind: 'format' },
  { id: 'R5', text: 'Submit the paper as a PDF', kind: 'format' }
]

const near = (a: number, b: number, tol: number): boolean => Math.abs(a - b) <= tol

// ── Suite ───────────────────────────────────────────────────────────────────────────────────────

export const suite: TestSuite = {
  name: 'Stated format (structure, words per page, Word layout, file check, student step, eval)',
  run: async (ctx) => {
    const work = mkdtempSync(join(tmpdir(), 'stated-format-'))
    try {
      // 1. Normalisation: units, ranges, odd and missing values
      ctx.step?.('normalise the model reply')
      assert.deepEqual(normalizeStatedFormat(null), {})
      assert.deepEqual(normalizeStatedFormat({ stated: 'nope' }), {})
      assert.deepEqual(normalizeStatedFormat({ stated: [] }), {})
      assert.ok(isNothingStated(normalizeStatedFormat({ stated: [] })))
      const n = normalizeStatedFormat(
        {
          stated: [
            { requirementId: 'R4', field: 'line-spacing', min: 1.5, max: 2 },
            { requirementId: 'R4', field: 'font-size', min: '12', max: '12' },
            { requirementId: 'R4', field: 'font-family', text: 'Times New Roman' },
            { requirementId: 'R4', field: 'font-family', text: 'times new roman' },
            { requirementId: 'R4', field: 'font-family', text: 'Arial' },
            { requirementId: 'R6', field: 'margins', min: 2.54, max: 2.54, unit: 'cm' },
            { requirementId: 'R3', field: 'pages', min: 4, max: 3 },
            { requirementId: 'R5', field: 'file-type', text: '.PDF' },
            { requirementId: 'R7', field: 'citation-style', text: '“APA 7th”' },
            { requirementId: 'R8', field: 'title-page', flag: true },
            { requirementId: 'R9', field: 'colour', text: 'blue' },
            { requirementId: 'R99', field: 'words', min: 500 },
            { requirementId: 'R3', field: 'words', min: -5 },
            'junk',
            null
          ]
        },
        ['R3', 'R4', 'R5', 'R6', 'R7', 'R8', 'R9']
      )
      assert.deepEqual(n.lineSpacing, { min: 1.5, max: 2 })
      assert.deepEqual(n.fontSizePt, { min: 12, max: 12 }, 'a number written as text is read')
      assert.deepEqual(n.fontFamily, ['Times New Roman', 'Arial'], 'faces deduplicated whatever their case, in order')
      assert.deepEqual(n.marginsIn, { min: 1, max: 1 }, '2.54 cm = 1 in')
      assert.deepEqual(n.pages, { min: 3, max: 4 }, 'a reversed range is put the right way round')
      assert.equal(n.fileType, 'pdf')
      assert.equal(n.citationStyle, 'APA 7th', 'quotes and symbols are dropped from a style name')
      assert.equal(n.titlePage, true)
      assert.equal(n.words, undefined, 'an id the call was not fed, or a negative value, states nothing')
      assert.deepEqual(n.from?.['line-spacing'], ['R4'])
      assert.deepEqual(n.from?.pages, ['R3'])
      assert.equal(n.from?.words, undefined)

      // Spacing written as Word's 240ths or a percentage; font sizes in pixels; bare margins in cm
      const units = normalizeStatedFormat({
        stated: [
          { requirementId: 'a', field: 'line-spacing', min: 480, max: 480 },
          { requirementId: 'b', field: 'font-size', min: 16, max: 16, unit: 'px' },
          { requirementId: 'c', field: 'margins', min: 3.81, max: 3.81 },
          { requirementId: 'd', field: 'margins', min: 25.4, unit: 'mm' },
          { requirementId: 'e', field: 'slides', min: 9.6, max: 12.2 },
          { requirementId: 'f', field: 'minutes', max: 5 }
        ]
      })
      assert.deepEqual(units.lineSpacing, { min: 2, max: 2 })
      const pct = normalizeStatedFormat({ stated: [{ requirementId: 'a', field: 'line-spacing', min: 150, max: 200 }] })
      assert.deepEqual(pct.lineSpacing, { min: 1.5, max: 2 })
      assert.deepEqual(units.fontSizePt, { min: 12, max: 12 }, '16 px = 12 pt')
      assert.deepEqual(units.marginsIn, { min: 1.5, max: 1.5 }, 'a bare 3.81 is centimetres (1.5 in); with "at least 25.4 mm" the tightest common window')
      assert.deepEqual(units.slides, { min: 10, max: 12 }, 'counts are whole')
      assert.deepEqual(units.minutes, { max: 5 })
      // Out of a sane range: dropped
      const odd = normalizeStatedFormat({
        stated: [
          { requirementId: 'a', field: 'font-size', min: 400 },
          { requirementId: 'a', field: 'line-spacing', min: 7 },
          { requirementId: 'a', field: 'file-type', text: 'carrier pigeon' },
          { requirementId: 'a', field: 'title-page', text: 'yes' },
          { requirementId: 'a', field: 'font-family', text: 'standard' },
          { requirementId: 'a', field: 'file-type', text: 'Microsoft Word' }
        ]
      })
      assert.equal(odd.fontSizePt, undefined)
      assert.equal(odd.lineSpacing, undefined)
      assert.equal(odd.titlePage, undefined, 'a title-page entry without a flag states nothing')
      assert.deepEqual(odd.fontFamily, ['standard'])
      assert.equal(odd.fileType, 'docx', 'an unknown type is skipped; "Microsoft Word" is docx')
      assert.equal(describeStatedFormat({}), 'nothing stated')
      assert.equal(describeStatedFormat(PAPER_FORMAT), 'line spacing 2 · 12 pt · Times New Roman · margins 1 in · 3–4 pages · hand in as pdf')

      // 2. The call reads only format and student-step lines, and none without a format line
      ctx.step?.('format call: lines, prompt, cache, no call without format lines')
      assert.deepEqual(statedFormatLines([{ id: 'R1', text: 'x', kind: 'content' }, { id: 'R2', text: 'Post by Friday', kind: 'logistics' }]), [])
      const lines = statedFormatLines(PAPER_REQS.concat([{ id: 'R6', text: 'Upload to the dropbox', kind: 'logistics' }]))
      assert.deepEqual(lines.map((l) => l.id), ['R3', 'R4', 'R5', 'R6'])
      assert.ok(buildStatedFormatPrompt(lines).startsWith('<requirements>\nR3. [format] The paper must be 3-4 pages long\n'))
      const seen: LlmJsonRequest[] = []
      setLlmInterceptor(async (req) => {
        seen.push(req)
        return {
          text: JSON.stringify({ stated: [{ requirementId: 'R4', field: 'line-spacing', min: 2, max: 2 }, { requirementId: 'R5', field: 'file-type', text: 'pdf' }] }),
          provider: 'gemini',
          model: 'test',
          finishReason: 'STOP',
          usedBackup: false
        }
      })
      try {
        const deps = { apiKey: 'test-key', signal: AbortSignal.timeout(10_000), cacheDir: work }
        assert.equal(await extractStatedFormat(deps, PAPER_REQS.slice(0, 2)), null, 'no format line → no call')
        assert.equal(seen.length, 0)
        const got = await extractStatedFormat(deps, PAPER_REQS)
        assert.equal(seen.length, 1)
        assert.equal(seen[0].systemInstruction, STATED_FORMAT_SYSTEM)
        assert.ok(!seen[0].promptText.includes('R1.'), 'content lines are not sent')
        assert.deepEqual(got, { lineSpacing: { min: 2, max: 2 }, fileType: 'pdf', from: { 'line-spacing': ['R4'], 'file-type': ['R5'] } })
        assert.deepEqual(await extractStatedFormat(deps, PAPER_REQS), got, 'same lines → cached reply')
        assert.equal(seen.length, 1, 'the second read made no call')
        assert.equal(await extractStatedFormat({ ...deps, apiKey: '', cacheDir: join(work, 'nokey') }, PAPER_REQS), null, 'no key → today')
      } finally {
        setLlmInterceptor(null)
      }

      // 3. Words per page, against simulated typesetting (real advance widths of each face, 563
      //    words of academic prose; docs/decisions.md 2026-12-12) and the commonly quoted figure
      ctx.step?.('words per page')
      const tnrDouble = wordsPerPage({ font: 'Times New Roman', sizePt: 12, spacing: 2, marginIn: 1 })
      assert.ok(near(tnrDouble, 322, 322 * 0.1), `TNR 12 double: ${tnrDouble} within 10% of the simulated 322`)
      assert.ok(tnrDouble >= 250 && tnrDouble <= 330, 'inside the quoted 250–330 a page')
      const tnrSingle = wordsPerPage({ font: 'Times New Roman', sizePt: 12, spacing: 1, marginIn: 1 })
      assert.ok(near(tnrSingle, 645, 645 * 0.1), `TNR 12 single: ${tnrSingle} within 10% of the simulated 645`)
      assert.ok(near(tnrSingle / tnrDouble, 2, 0.05), 'single spacing holds twice the words')
      const arialDouble = wordsPerPage({ font: 'Arial', sizePt: 12, spacing: 2, marginIn: 1 })
      assert.ok(near(arialDouble, 293, 293 * 0.1), `Arial 12 double: ${arialDouble} within 10% of the simulated 293`)
      assert.ok(arialDouble < tnrDouble, 'a wider face holds fewer words')
      const today = wordsPerPage(pageLayoutFor(null))
      assert.deepEqual(pageLayoutFor(null), { font: 'Georgia', sizePt: 11, spacing: 320 / 240, marginIn: 1 })
      assert.ok(near(today, 494, 494 * 0.1), `today's Georgia 11 pt layout: ${today} within 10% of the simulated 494`)
      assert.ok(wordsPerPage({ font: 'Times New Roman', sizePt: 12, spacing: 2, marginIn: 1.25 }) < tnrDouble, 'wider margins hold fewer words')
      assert.ok(wordsPerPage({ font: 'Unknown Face', sizePt: 12, spacing: 2, marginIn: 1 }) > 0)

      // Page windows and the writer's target
      assert.deepEqual(pageWindow({ min: 3, max: 3 }), { min: 2.75, max: 3 })
      assert.deepEqual(pageWindow({ min: 3, max: 4 }), { min: 3, max: 4 })
      assert.deepEqual(pageWindow({ min: 5 }), { min: 5, max: 6 })
      assert.deepEqual(pageWindow({ max: 2 }), { min: 1, max: 2 })
      assert.equal(lengthTargetFor({}), null)
      assert.equal(lengthTargetFor(null), null)
      const target = lengthTargetFor(PAPER_FORMAT)
      assert.ok(target)
      assert.equal(target.wordsPerPage, tnrDouble, 'pages × the words per page of the file the app builds')
      assert.equal(target.words.min, Math.round((3 * tnrDouble) / 10) * 10)
      assert.equal(target.words.max, Math.round((4 * tnrDouble) / 10) * 10)
      assert.equal(target.basis, '3–4 pages at 12 pt Times New Roman, double spaced')
      assert.deepEqual(lengthTargetFor({ words: { min: 1000, max: 1000 }, pages: { min: 9, max: 9 } })?.words, { min: 900, max: 1100 }, 'stated words win over pages')
      assert.deepEqual(lengthTargetFor({ words: { max: 800 } })?.words, { min: 600, max: 800 })
      const block = buildStatedFormatBlock(PAPER_FORMAT, 'paper')
      assert.ok(block.startsWith('<stated_format>') && block.includes(`Write ${target.words.min}–${target.words.max} words`))
      assert.equal(buildStatedFormatBlock(PAPER_FORMAT, 'presentation'), '', 'a deck gets no paper length')
      assert.equal(buildStatedFormatBlock({ fileType: 'pdf' }, 'paper'), '', 'a file type alone changes nothing the writer does')
      assert.ok(buildStatedFormatBlock({ slides: { min: 10, max: 12 }, minutes: { min: 5, max: 5 } }, 'presentation').includes('produce 9–11 content slides'))
      assert.ok(buildStatedFormatBlock({ citationStyle: 'MLA' }, 'presentation').includes('in MLA style'))

      // 4. Nothing stated → today's files, byte for byte
      ctx.step?.('nothing stated: today\'s files')
      assert.equal(withStatedFormat(PAPER_BP, null), PAPER_BP)
      assert.equal(withStatedFormat(PAPER_BP, {}), PAPER_BP)
      assert.equal(withStatedFormat(PAPER_BP, { from: { pages: ['R1'] } }), PAPER_BP)
      assert.equal(docxLayoutFor({ fileType: 'pdf' }).stated, false, 'a file type alone does not change the Word file')
      withFixedDate(() => {
        assert.equal(contentHash(buildDocxBuffer(PAPER_BP)), BASELINE.docxPaper, 'paper .docx unchanged')
        assert.equal(contentHash(buildDocxBuffer(DECK_BP)), BASELINE.docxDeck, 'deck notes .docx unchanged')
        assert.equal(contentHash(buildPptxBuffer(DECK_BP)), BASELINE.pptxDeck, '.pptx unchanged')
        assert.equal(contentHash(buildDocxBuffer(withStatedFormat(PAPER_BP, { fileType: 'pdf', pages: { min: 3, max: 4 } }))), BASELINE.docxPaper, 'only a type and a length: same file')
        assert.equal(contentHash(buildDocxBuffer(withStatedFormat(DECK_BP, PAPER_FORMAT))), BASELINE.docxDeck, 'a deck\'s notes keep their layout')
        assert.equal(contentHash(buildPptxBuffer(withStatedFormat(DECK_BP, PAPER_FORMAT))), BASELINE.pptxDeck, 'a deck keeps its layout')
      })

      // 5. The Word builder applies each field; read back from the built file
      ctx.step?.('Word builder applies the stated layout')
      const stated: StatedFormat = { ...PAPER_FORMAT, marginsIn: { min: 1.25, max: 1.25 }, titlePage: true }
      const built = buildDocxBuffer(withStatedFormat(RICH_PAPER_BP, stated))
      const doc = readDocxLayout(built)
      assert.ok(doc)
      const texts = doc.paragraphs.filter((p) => p.text.trim())
      assert.ok(texts.length >= 10)
      assert.deepEqual([...new Set(texts.map((p) => p.spacing))], [2], 'every text paragraph double spaced: title, headings, lists, references')
      const runs = texts.flatMap((p) => p.runs)
      const code = runs.filter((r) => isMonospaceFace(r.font))
      assert.ok(code.length > 0, 'inline code keeps its monospace face')
      const prose = runs.filter((r) => !isMonospaceFace(r.font))
      assert.deepEqual([...new Set(prose.map((r) => r.font))], ['Times New Roman'])
      assert.deepEqual([...new Set(prose.map((r) => r.sizePt))], [12])
      assert.deepEqual(doc.margins, [1.25, 1.25, 1.25, 1.25])
      assert.equal(doc.titlePage, true)
      const docXml = zipEntry(built, 'word/document.xml')
      assert.ok(docXml.includes('w:firstLine="720"'), 'prose paragraphs indented half an inch')
      assert.ok(docXml.includes('A heading inside the text') && docXml.includes('second step'))
      // A range "1.5 or double" → double; one size from a range → the smaller; "standard" → TNR
      assert.deepEqual(
        (({ font, sz, line, marginTwips, titlePage }) => ({ font, sz, line, marginTwips, titlePage }))(
          docxLayoutFor({ lineSpacing: { min: 1.5, max: 2 }, fontSizePt: { min: 11, max: 12 }, fontFamily: ['standard'] })
        ),
        { font: 'Times New Roman', sz: 22, line: 480, marginTwips: 1440, titlePage: false }
      )
      // One field alone changes only that field
      const onlySpacing = readDocxLayout(withFixedDate(() => buildDocxBuffer(withStatedFormat(PAPER_BP, { lineSpacing: { min: 2, max: 2 } }))))
      assert.ok(onlySpacing)
      assert.ok(onlySpacing.paragraphs.filter((p) => p.text.trim()).every((p) => p.spacing === 2))
      assert.ok(onlySpacing.paragraphs.flatMap((p) => p.runs).some((r) => r.font === 'Georgia'), 'faces stay today\'s')
      assert.equal(onlySpacing.titlePage, false)
      // Today's file: no title page, Georgia body, 1 in margins
      const todayDoc = readDocxLayout(withFixedDate(() => buildDocxBuffer(PAPER_BP)))
      assert.ok(todayDoc)
      assert.equal(todayDoc.titlePage, false)
      assert.deepEqual(todayDoc.margins, [1, 1, 1, 1])

      // 6. The file check
      ctx.step?.('file check')
      const metFile = buildDocxBuffer(withStatedFormat(PAPER_BP, PAPER_FORMAT))
      const metDoc = readDocxLayout(metFile)
      assert.ok(metDoc)
      const metChecks = checkDocxAgainstFormat(PAPER_FORMAT, metDoc, 'p.docx')
      assert.deepEqual(metChecks.map((c) => [c.field, c.ok]), [
        ['line-spacing', true],
        ['font-size', true],
        ['font-family', true],
        ['margins', true],
        ['pages', false]
      ], 'the layout is met; a stub paper is far short of 3 pages')
      const unmet = checkDocxAgainstFormat(PAPER_FORMAT, todayDoc, 'p.docx')
      assert.deepEqual(unmet.filter((c) => !c.ok).map((c) => c.field), ['line-spacing', 'font-size', 'font-family', 'pages'])
      assert.equal(unmet.find((c) => c.field === 'font-family')?.observed, 'Calibri, Georgia')
      // "standard" accepts any common face; words within 10%
      assert.ok(checkDocxAgainstFormat({ fontFamily: ['standard'] }, metDoc, 'p')[0].ok)
      assert.ok(checkDocxAgainstFormat({ fontFamily: ['standard'] }, todayDoc, 'p')[0].ok)
      assert.ok(checkDocxAgainstFormat({ words: { min: metDoc.bodyWords, max: metDoc.bodyWords } }, metDoc, 'p')[0].ok)
      assert.ok(!checkDocxAgainstFormat({ words: { min: metDoc.bodyWords * 2 } }, metDoc, 'p')[0].ok)
      assert.ok(checkDocxAgainstFormat({ titlePage: false }, metDoc, 'p')[0].ok)
      assert.ok(!checkDocxAgainstFormat({ titlePage: true }, metDoc, 'p')[0].ok)
      // Pages: the same formula on the file's own layout
      const longPaper = {
        ...PAPER_BP,
        sections: [{ heading: 'Body', paragraphs: Array.from({ length: 12 }, () => Array.from({ length: 80 }, (_, i) => `word${i}`).join(' ')) }],
        citations: []
      } as unknown as DeliverableBlueprint
      const longDoc = readDocxLayout(buildDocxBuffer(withStatedFormat(longPaper, PAPER_FORMAT)))
      assert.ok(longDoc)
      assert.ok(near(longDoc.bodyWords, 961, 2), 'body words: headings in, title block out')
      const pagesCheck = checkDocxAgainstFormat({ ...PAPER_FORMAT, pages: { min: 3, max: 3 } }, longDoc, 'p').find((c) => c.field === 'pages')
      assert.ok(pagesCheck?.ok, `961 words double spaced is about 3 pages (${pagesCheck?.observed})`)
      // Slides: an exact count allows one either way and the cover may or may not count
      const deckFile = buildPptxBuffer(DECK_BP)
      const slideCount = readPptxSlideCount(deckFile)
      assert.ok(slideCount !== null && slideCount >= 3)
      assert.ok(checkSlidesAgainstFormat({ slides: { min: slideCount - 1, max: slideCount - 1 } }, slideCount, 'd')[0].ok)
      assert.ok(checkSlidesAgainstFormat({ slides: { min: slideCount + 1, max: slideCount + 1 } }, slideCount, 'd')[0].ok)
      assert.ok(!checkSlidesAgainstFormat({ slides: { min: slideCount + 5, max: slideCount + 8 } }, slideCount, 'd')[0].ok)
      assert.equal(readPptxSlideCount(metFile), null, 'a Word file is not a deck')
      assert.equal(readDocxLayout(Buffer.from('not a zip')), null)

      // 7. Coverage decided by the file; the PDF requirement becomes a student step
      ctx.step?.('coverage by file and the PDF step')
      const folder = join(work, 'deliverable')
      rmSync(folder, { recursive: true, force: true })
      mkdirSync(folder, { recursive: true })
      const paperPath = join(folder, 'Trade Policy - Paper.docx')
      writeFileSync(paperPath, metFile)
      const summary: PortalDeliverableSummary = {
        kind: 'paper',
        folderPath: folder,
        files: [{ label: 'Paper (Word)', path: paperPath, kind: 'docx' }],
        humanSteps: []
      }
      const reqText = Object.fromEntries(PAPER_REQS.map((r) => [r.id, r.text]))
      const fc = checkDeliverableFormat(PAPER_FORMAT, summary, reqText)
      assert.deepEqual(fc.studentSteps, [
        { kind: 'convert-file', fileLabel: 'Paper (Word)', filePath: paperPath, from: 'docx', to: 'pdf', requirement: 'Submit the paper as a PDF' }
      ])
      assert.deepEqual(fc.stepOnly, ['R5'])
      assert.equal(fc.byRequirement.R4?.status, 'covered')
      assert.equal(fc.byRequirement.R3?.status, 'partial')
      assert.ok(fc.byRequirement.R3?.where.startsWith('about ') && fc.byRequirement.R3.where.includes('— asked 3–4 pages'), fc.byRequirement.R3?.where)
      assert.equal(fc.byRequirement.R5, undefined)
      // A type the app builds is met by the file itself; no step
      const asWord = checkDeliverableFormat({ fileType: 'docx', from: { 'file-type': ['R5'] } }, summary, reqText)
      assert.deepEqual(asWord.studentSteps, [])
      assert.deepEqual(asWord.byRequirement.R5, { status: 'covered', where: 'built as docx' })
      // A deck asked as PDF: the step names the deck; a study guide .docx beside it is not judged
      const deckSummary: PortalDeliverableSummary = {
        kind: 'presentation',
        folderPath: folder,
        files: [
          { label: 'Slides', path: join(folder, 'd.pptx'), kind: 'pptx' },
          { label: 'Study guide', path: join(folder, 'g.docx'), kind: 'docx' }
        ],
        humanSteps: []
      }
      const deckCheck = checkDeliverableFormat({ fileType: 'pdf', slides: { min: 2, max: 2 }, from: { 'file-type': ['R1'], slides: ['R2'] } }, deckSummary, {}, (p) =>
        p.endsWith('.pptx') ? deckFile : metFile
      )
      assert.deepEqual(deckCheck.studentSteps.map((s) => [s.fileLabel, s.from, s.to]), [['Slides', 'pptx', 'pdf']])
      assert.deepEqual(deckCheck.fields.map((c) => c.field), ['slides'])
      // checkSpecCoverage: format lines decided by the file, the PDF line leaves the items
      const report = await checkSpecCoverage({ apiKey: '', signal: AbortSignal.timeout(10_000), requirements: PAPER_REQS, blueprint: PAPER_BP, fileCheck: fc })
      assert.deepEqual(report.items.map((i) => i.id), ['R1', 'R2', 'R3', 'R4'])
      assert.deepEqual(report.items.filter((i) => i.decidedBy === 'file').map((i) => [i.id, i.status]), [['R3', 'partial'], ['R4', 'covered']])
      assert.ok(report.summary.missing.some((m) => m.startsWith('The paper must be 3-4 pages long (the file: about ')))
      assert.deepEqual(report.fileSteps, fc.studentSteps)
      assert.equal(report.formatChecks?.length, 5)
      // Without a file check: today's report, no new fields
      const plain = await checkSpecCoverage({ apiKey: '', signal: AbortSignal.timeout(10_000), requirements: PAPER_REQS, blueprint: PAPER_BP })
      assert.ok(!('formatChecks' in plain) && !('fileSteps' in plain))
      assert.ok(plain.items.every((i) => i.decidedBy !== 'file'))
      // applySpecCoverage puts the structured step on the summary
      const plan: SpecPlan = {
        selection: { sources: [{ title: 'Paper instructions' }] } as unknown as SpecPlan['selection'],
        requirements: PAPER_REQS,
        checklistBlock: '',
        fromCache: false,
        statedFormat: PAPER_FORMAT
      }
      const logs: string[] = []
      await applySpecCoverage({ apiKey: '', signal: AbortSignal.timeout(10_000), plan, summary, blueprint: PAPER_BP, onLog: (_l, m) => logs.push(m) })
      assert.deepEqual(summary.studentSteps, fc.studentSteps)
      assert.ok(logs.some((l) => l.startsWith('[Format] File check: 4/5 stated field(s) met — not met: pages') && l.includes('left for the student: docx → pdf')))
      const saved = JSON.parse(readFileSync(join(folder, '.coverage.json'), 'utf8')) as { fileSteps?: unknown }
      assert.deepEqual(saved.fileSteps, fc.studentSteps)
      // No stated format: no step, nothing new on the summary
      const bare: PortalDeliverableSummary = { ...summary, humanSteps: [] }
      delete bare.studentSteps
      await applySpecCoverage({ apiKey: '', signal: AbortSignal.timeout(10_000), plan: { ...plan, statedFormat: null }, summary: bare, blueprint: PAPER_BP })
      assert.ok(!('studentSteps' in bare))

      // 8. Eval: the purpose, the neutral reply, a fixed synthetic reply, the scorer and the sheet
      ctx.step?.('eval: tap, scorer, sheet')
      assert.equal(classifyLlmCall({ systemInstruction: STATED_FORMAT_SYSTEM }), 'stated-format')
      assert.deepEqual(DEFAULT_RECORD_PURPOSES, ['requirements', 'stated-format'])
      const formatReq = { systemInstruction: STATED_FORMAT_SYSTEM, promptText: buildStatedFormatPrompt(lines), tier: 'turbo' } as unknown as LlmJsonRequest
      const emptyTap = createEvalTap({ caseId: 'u', cassette: null, mode: 'replay' })
      const neutral = await emptyTap.intercept(formatReq)
      assert.deepEqual(JSON.parse(neutral?.text ?? ''), { stated: [] }, 'no cassette: nothing stated (today\'s file)')
      assert.equal(emptyTap.misses(), 1)
      const fixedTap = createEvalTap({ caseId: 'u', cassette: { version: 1, entries: {}, byPurpose: { 'stated-format': '{"stated":[{"requirementId":"R4","field":"line-spacing","min":2,"max":2}]}' } }, mode: 'replay' })
      const fixed = await fixedTap.intercept(formatReq)
      assert.ok(fixed?.text.includes('line-spacing'))
      assert.equal(fixedTap.misses(), 0)
      assert.equal(fixedTap.calls()[0].answeredBy, 'cassette')
      assert.deepEqual(fixedTap.cassette().byPurpose, { 'stated-format': fixed?.text })

      const layout = observeDocxLayout(metFile)
      assert.deepEqual(layout, { lineSpacings: [2], fontSizesPt: [12], fonts: ['Times New Roman'], marginsIn: [1], titlePage: false })
      const sheetTarget = { kind: 'file' as const, id: 'paper', format: 'docx' as const, statedFormat: { lineSpacing: 2, fontSizePt: 12, fontFamily: ['Times New Roman'], marginsIn: 1, titlePage: false, convertTo: 'pdf' } }
      const delivery = (files: DeliveryResult['files'], steps?: DeliveryResult['studentSteps']): DeliveryResult =>
        ({ caseId: 'u', landing: 'file', standIn: [], parts: [], files, fields: [], safety: {}, itemStatus: 'done', ...(steps ? { studentSteps: steps } : {}) }) as unknown as DeliveryResult
      const okFiles = [{ name: 'X - Paper.docx', format: 'docx' as const, bytes: 1, layout: layout ?? undefined }]
      const step = [{ kind: 'convert-file', from: 'docx', to: 'pdf' }]
      assert.deepEqual(statedFormatFaults({ targets: [sheetTarget] }, delivery(okFiles, step)), [])
      assert.deepEqual(statedFormatFaults({ targets: [sheetTarget] }, delivery(okFiles)), ['paper: docx to pdf step'])
      const todayLayout = observeDocxLayout(withFixedDate(() => buildDocxBuffer(PAPER_BP)))
      assert.deepEqual(
        statedFormatFaults({ targets: [sheetTarget] }, delivery([{ name: 'X - Paper.docx', format: 'docx', bytes: 1, layout: todayLayout ?? undefined }], step)),
        ['paper: line spacing', 'paper: font size', 'paper: font']
      )
      assert.deepEqual(statedFormatFaults({ targets: [sheetTarget] }, delivery([{ name: 'X - Paper.docx', format: 'docx', bytes: 1 }], step)), ['paper: layout unreadable'])
      assert.deepEqual(statedFormatFaults({ targets: [sheetTarget] }, delivery([], step)), [], 'a missing file is the unmet-target rule\'s')
      assert.deepEqual(statedFormatFaults({ targets: [{ ...sheetTarget, statedFormat: { fontFamily: ['standard'] } }] }, delivery([{ name: 'X - Paper.docx', format: 'docx', bytes: 1, layout: todayLayout ?? undefined }])), [])

      const sheet: ExpectedSheet = {
        caseId: 'u',
        taskType: 'file-deliverable',
        sources: [{ id: 'page', label: 'Paper page', role: 'assignment-page', anchors: ['the paper must be 3-4 pages long', 'double spaced in 12 point Times New Roman'] }],
        requirements: [{ id: 'len', text: 'Three to four pages', anchors: ['the paper must be 3-4 pages long'] }],
        targets: [sheetTarget],
        draftedBy: 'test'
      } as unknown as ExpectedSheet
      assert.ok(validateExpectedSheet(sheet).ok, JSON.stringify(validateExpectedSheet(sheet)))
      const bad = (statedFormat: unknown, format = 'docx'): string[] => {
        const v = validateExpectedSheet({ ...sheet, targets: [{ ...sheetTarget, format, statedFormat }] })
        return v.ok ? [] : v.errors
      }
      assert.ok(bad({ pages: 3 }).some((e) => e.includes('unknown field(s): pages') && e.includes('lengths are not checked')))
      assert.ok(bad({ lineSpacing: 9 }).some((e) => e.includes('lineSpacing must be a number from 1 to 3')))
      assert.ok(bad({ fontFamily: [] }).some((e) => e.includes('fontFamily')))
      assert.ok(bad({ convertTo: 'docx' }).some((e) => e.includes("target's own format")))
      assert.ok(bad({ lineSpacing: 2 }, 'pptx').some((e) => e.includes('.docx targets only')))
      assert.deepEqual(bad({ convertTo: 'pdf' }, 'pptx'), [])
      // The scorer fails the case on a fault, with its own code
      const scored = scoreDelivery({ ...sheet, targets: [sheetTarget] }, delivery(okFiles))
      assert.deepEqual(scored.score.statedFormatUnmet, ['paper: docx to pdf step'])
      assert.ok(scored.failures.some((f) => f.code === 'format-unmet'))
      const clean = scoreDelivery({ ...sheet, targets: [sheetTarget] }, delivery(okFiles, step))
      assert.deepEqual(clean.score.statedFormatUnmet, [])
    } finally {
      setLlmInterceptor(null)
      rmSync(work, { recursive: true, force: true })
    }
  }
}
