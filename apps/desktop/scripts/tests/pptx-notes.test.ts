/**
 * Speaker notes in a deck PptxGenJS writes (portal/deliver/pptx-notes.ts, format/markup.ts
 * `notesPlainText`). Found by `npm run eval -- --messy` (2026-12-18): every presentation case lost
 * its notes' structure and showed "## " before a heading, because the notes were read as one line
 * of inline markup and PptxGenJS writes them as one paragraph. A real PptxGenJS deck, read back the
 * way PowerPoint and the eval read it (paragraph elements only). Zero network.
 */
import assert from 'node:assert/strict'
import PptxGenJS from 'pptxgenjs'
import { officeLinesText } from '../../electron/services/autofill/eval/office-text'
import { notesPlainText } from '../../electron/services/autofill/format/markup'
import { listZipEntries } from '../../electron/services/autofill/portal/documents/document-extractor'
import { notesParagraphsXml, withNotesParagraphs } from '../../electron/services/autofill/portal/deliver/pptx-notes'
import type { TestSuite } from './suites'

const NOTES = [
  'Open with the question the audience came for.',
  '',
  '## Why ports kept ledgers',
  '',
  'The harbour master wrote **every tide** down, *by hand*, and the [ledger](https://example.edu/ledger) survives.',
  '',
  '- first point',
  '- second point'
].join('\n')

async function deck(notes: string): Promise<Buffer> {
  const pptx = new PptxGenJS()
  const slide = pptx.addSlide()
  slide.addText('A slide', { x: 1, y: 1, w: 6, h: 1 })
  slide.addNotes(notes)
  const out = await pptx.write({ outputType: 'nodebuffer' })
  return Buffer.isBuffer(out) ? out : Buffer.from(out as ArrayBuffer)
}

export const suite: TestSuite = {
  name: 'speaker notes as paragraphs',
  run: async () => {
    // The writer's markup read as blocks: one block per line, no marks, a link's address kept
    const plain = notesPlainText(NOTES)
    assert.equal(
      plain,
      [
        'Open with the question the audience came for.',
        '',
        'Why ports kept ledgers',
        '',
        'The harbour master wrote every tide down, by hand, and the ledger (https://example.edu/ledger) survives.',
        '',
        '• first point',
        '• second point'
      ].join('\n')
    )
    assert.equal(notesPlainText('Plain notes, one line.'), 'Plain notes, one line.')

    // As PptxGenJS writes them, the notes are one paragraph: read back, one line
    const raw = await deck(plain)
    const before = officeLinesText(raw, 'pptx')
    assert.ok(!before.split('\n').includes('Why ports kept ledgers'), 'PptxGenJS alone: the heading runs into the text around it')

    // Rewritten: every block a paragraph of its own, in order, nothing else of the file changed
    const fixed = withNotesParagraphs(raw)
    const lines = officeLinesText(fixed, 'pptx').split('\n')
    // The reader marks where a slide's notes start ("Notes: " before their first line)
    const at = (l: string): number => lines.findIndex((x) => x === l || x === `Notes: ${l}`)
    assert.ok(at('Open with the question the audience came for.') >= 0, lines.join(' | '))
    assert.ok(at('Why ports kept ledgers') > at('Open with the question the audience came for.'), lines.join(' | '))
    assert.ok(at('• first point') > at('Why ports kept ledgers') && at('• second point') === at('• first point') + 1, lines.join(' | '))
    assert.ok(!lines.some((l) => /^#|\*\*|\]\(/.test(l)), 'no markup marks')
    assert.deepEqual(
      listZipEntries(fixed).map((e) => e.name),
      listZipEntries(raw).map((e) => e.name),
      'every part kept, in order'
    )
    assert.ok(officeLinesText(fixed, 'pptx').includes('A slide'), 'the slide itself unchanged')

    // Notes of one line, and a file that is not a deck, are left as they are
    const oneLine = await deck('Just one line.')
    assert.equal(withNotesParagraphs(oneLine), oneLine)
    const notADeck = Buffer.from('not a zip at all')
    assert.equal(withNotesParagraphs(notADeck), notADeck)
    assert.equal(notesParagraphsXml('<p:notes/>'), '<p:notes/>')
    console.log('  ✓ speaker notes: markup read as blocks, one paragraph per block in the written deck, the rest of the file kept')
  }
}
