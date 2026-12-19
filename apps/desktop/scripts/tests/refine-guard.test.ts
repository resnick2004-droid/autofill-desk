/**
 * Unit tests for Step 4 Feedback & Refine Hardening:
 *  1. Grounding & rubric snapshot persisted in `.blueprint.json` and preserved across Refine passes
 *  2. Tag-aware Refine directives (deliverables + writing drafts)
 *  3. Post-refine regression guard (collapse, dropped slides, blank slot repair, wrong direction, receipt)
 *  4. Point-in-time Undo snapshot backup & byte-for-byte restore
 *  5. Critique chip toggle add/remove preserving custom student wording
 */
import assert from 'assert'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  buildTagAwareRefineDirectives,
  countBlueprintTotalWords,
  guardRefinedBlueprint,
  loadStoredBlueprint,
  restoreDeliverableUndoSnapshot,
  saveDeliverableUndoSnapshot,
  writeDeliverableFiles,
  type DeliverableBlueprint
} from '../../electron/services/autofill/portal/deliver/deliverable-engine'
import {
  buildWritingTagDirectives,
  guardRefinedWriting
} from '../../electron/services/autofill/portal/writing/draft-refine'
import { toggleCritiquePromptText } from '../../src/autofill/today-model'

const tempDir = mkdtempSync(join(tmpdir(), 'autofill-refine-guard-test-'))

function makeDeckBlueprint(slideCount = 5, wordsPerSlide = 40): DeliverableBlueprint {
  const filler = Array.from({ length: wordsPerSlide }, (_, i) => `evidence${i}`).join(' ')
  return {
    title: 'Carbon Pricing Policy Review',
    subtitle: 'ECON-320',
    kind: 'presentation',
    slides: Array.from({ length: slideCount }, (_, idx) => ({
      heading: `Slide ${idx + 1} Claim`,
      layout: 'editorial-split',
      bullets: [`Point A on slide ${idx + 1}`, `Point B on slide ${idx + 1}`],
      speakerNotes: `Speaker notes for slide ${idx + 1}: ${filler}`
    })),
    sections: [],
    citations: ['Stern (2007). The Economics of Climate Change.', 'Week 8 Lecture Slides — Carbon Markets.'],
    humanStepsRemaining: ['Practice talking points before presenting.']
  }
}

try {
  // -------------------------------------------------------------------------
  // 1. Grounding & rubric snapshot persisted and preserved across refines
  // -------------------------------------------------------------------------
  const folder = join(tempDir, 'ECON-320 - Carbon Pricing Policy Review')
  const bp1 = makeDeckBlueprint(5, 35)
  writeDeliverableFiles(bp1, 'ECON-320', undefined, {
    exactFolderPath: folder,
    groundingSnapshot: {
      courseContextBlock: 'Week 8 Lecture: Marginal abatement cost curves equalize across firms under cap-and-trade.',
      courseSources: [{ title: 'Week 8 Lecture Slides', sourceKind: 'slides' }],
      assignmentSpecBlock: 'Rubric: Must compare carbon tax vs cap-and-trade and cite at least two course readings.'
    }
  })

  const loaded1 = loadStoredBlueprint(folder)
  assert.ok(loaded1?.groundingSnapshot?.courseContextBlock?.includes('Marginal abatement cost'))
  assert.ok(loaded1?.groundingSnapshot?.assignmentSpecBlock?.includes('cap-and-trade'))

  // Rewriting without passing groundingSnapshot (what Refine does) MUST preserve it
  const bp2 = makeDeckBlueprint(5, 28)
  writeDeliverableFiles(bp2, 'ECON-320', undefined, { exactFolderPath: folder })
  const loaded2 = loadStoredBlueprint(folder)
  assert.ok(
    loaded2?.groundingSnapshot?.courseContextBlock?.includes('Marginal abatement cost'),
    'groundingSnapshot must be preserved across Refine rewrites'
  )
  assert.ok(
    loaded2?.groundingSnapshot?.assignmentSpecBlock?.includes('Rubric:'),
    'assignmentSpecBlock must be preserved across Refine rewrites'
  )

  // -------------------------------------------------------------------------
  // 2. Tag-aware Refine directives
  // -------------------------------------------------------------------------
  const dirText = buildTagAwareRefineDirectives(
    ['too-long', 'too-formal', 'needs-course-material', 'missed-requirement'],
    800,
    5,
    0
  )
  assert.ok(dirText.includes('LENGTH REDUCTION') && dirText.includes('600 words'))
  assert.ok(dirText.includes('NATURAL STUDENT VOICE'))
  assert.ok(dirText.includes('COURSE GROUNDING'))
  assert.ok(dirText.includes('RUBRIC COMPLETENESS'))
  assert.ok(dirText.includes('Keep all 5 slides'))

  // -------------------------------------------------------------------------
  // 3. Post-refine regression guard
  // -------------------------------------------------------------------------
  const orig = makeDeckBlueprint(5, 40)
  const origWords = countBlueprintTotalWords(orig)
  assert.ok(origWords > 200)

  // 3a. Collapsed output is rejected
  const collapsed: DeliverableBlueprint = { ...orig, slides: [{ heading: 'Tiny', layout: 'title', bullets: ['Hi'], speakerNotes: '' }] }
  const resCollapsed = guardRefinedBlueprint(orig, collapsed, 'Make it shorter', ['too-long'])
  assert.ok(resCollapsed.rejectedReason, 'collapsed draft must be rejected')
  assert.strictEqual(resCollapsed.blueprint, orig, 'rejected guard must return original untouched')

  // 3b. Unintentional slide drop (5 -> 2) is rejected
  const droppedSlides = makeDeckBlueprint(2, 95)
  const resDropped = guardRefinedBlueprint(orig, droppedSlides, 'Sound more natural', ['too-formal'])
  assert.ok(resDropped.rejectedReason?.includes('dropped slides'), 'accidental slide drop must be rejected')

  // 3c. Explicit slide reduction ("reduce to 2 slides") IS allowed
  const resExplicitDrop = guardRefinedBlueprint(orig, droppedSlides, 'Please reduce to 2 slides', [])
  assert.strictEqual(resExplicitDrop.rejectedReason, undefined, 'explicit slide reduction should be allowed')

  // 3d. Individual blank slide is repaired from existing + guardNote emitted
  const oneBlank: DeliverableBlueprint = {
    ...makeDeckBlueprint(5, 30),
    slides: makeDeckBlueprint(5, 30).slides.map((s, i) =>
      i === 2 ? { heading: 'Slide 3 Claim', layout: 'editorial-split', bullets: [], speakerNotes: '' } : s
    )
  }
  const resBlank = guardRefinedBlueprint(orig, oneBlank, 'Tighten wording', ['too-long'])
  assert.strictEqual(resBlank.rejectedReason, undefined)
  assert.ok(resBlank.blueprint.slides[2].bullets.length > 0, 'blank slide should be repaired from existing')
  assert.ok(resBlank.guardNote?.includes('slide 3'), 'guardNote should mention repaired slide')
  assert.ok(resBlank.changeReceipt.includes('shorter'), 'receipt should report word reduction')
  assert.ok(resBlank.changeReceipt.includes('5 slides') && resBlank.changeReceipt.includes('2 sources kept'))

  // 3e. Direction warning when too-long actually got longer
  const longer = makeDeckBlueprint(5, 55)
  const resWrongDir = guardRefinedBlueprint(orig, longer, 'Make it shorter', ['too-long'])
  assert.ok(resWrongDir.guardNote?.includes('longer than before'), 'too-long growing should emit a guardNote')

  // -------------------------------------------------------------------------
  // 4. Undo snapshot backup & byte-for-byte restore
  // -------------------------------------------------------------------------
  const origBlueprintBytes = readFileSync(join(folder, '.blueprint.json'), 'utf8')
  const saved = saveDeliverableUndoSnapshot(folder)
  assert.strictEqual(saved, true)

  // Mutate files and drop an extra orphan file
  const bpMutated = makeDeckBlueprint(5, 60)
  writeDeliverableFiles(bpMutated, 'ECON-320', undefined, { exactFolderPath: folder })
  const orphanPath = join(folder, 'orphan-extra.txt')
  writeFileSync(orphanPath, 'temporary', 'utf8')
  assert.notStrictEqual(readFileSync(join(folder, '.blueprint.json'), 'utf8'), origBlueprintBytes)

  const restored = restoreDeliverableUndoSnapshot(folder)
  assert.ok(restored, 'restoreDeliverableUndoSnapshot should return restored summary')
  assert.strictEqual(
    readFileSync(join(folder, '.blueprint.json'), 'utf8'),
    origBlueprintBytes,
    'blueprint must be restored byte-for-byte'
  )
  assert.strictEqual(existsSync(orphanPath), false, 'orphan file from undone refine must be removed')
  assert.strictEqual(existsSync(join(folder, '.undo-snapshot')), false, 'undo snapshot dir must be cleaned up')

  // -------------------------------------------------------------------------
  // 5. Open-writing Refine guard + directives
  // -------------------------------------------------------------------------
  const wDir = buildWritingTagDirectives(['too-long', 'too-formal'], 200)
  assert.ok(wDir.includes('150 words') && wDir.includes('NATURAL STUDENT VOICE'))

  const origPost = [
    { label: 'Subject', text: 'Carbon pricing tradeoffs in regional markets' },
    {
      label: 'Body',
      text: Array.from({ length: 80 }, (_, i) => `word${i}`).join(' ')
    }
  ]
  const shorterPost = [
    { label: 'Subject', text: 'Carbon pricing tradeoffs' },
    {
      label: 'Body',
      text: Array.from({ length: 58 }, (_, i) => `clean${i}`).join(' ')
    }
  ]
  const wOk = guardRefinedWriting(origPost, shorterPost, ['too-long'])
  assert.strictEqual(wOk.rejectedReason, undefined)
  assert.ok(wOk.changeReceipt.includes('shorter'), 'writing receipt should report reduction')

  const wCollapse = guardRefinedWriting(
    origPost,
    [{ label: 'Subject', text: 'Hi' }, { label: 'Body', text: 'Too short.' }],
    ['too-long']
  )
  assert.ok(wCollapse.rejectedReason, 'collapsed writing revision must be rejected')

  // -------------------------------------------------------------------------
  // 6. Critique chip toggle add/remove preserves custom student text
  // -------------------------------------------------------------------------
  const chipA = 'Make it noticeably tighter and more concise without losing key evidence.'
  const chipB = 'Make the phrasing sound more natural, direct, and conversational like a real student.'
  let text = 'Focus slide 3 on Kenya.'
  text = toggleCritiquePromptText(text, chipA, true)
  assert.strictEqual(text, `Focus slide 3 on Kenya. ${chipA}`)
  // Idempotent on second add
  assert.strictEqual(toggleCritiquePromptText(text, chipA, true), text)
  // Add second chip
  text = toggleCritiquePromptText(text, chipB, true)
  assert.ok(text.includes(chipA) && text.includes(chipB) && text.includes('Focus slide 3 on Kenya.'))
  // Uncheck chipA -> removes ONLY chipA, preserves custom text + chipB
  text = toggleCritiquePromptText(text, chipA, false)
  assert.strictEqual(text, `Focus slide 3 on Kenya. ${chipB}`)
  // Uncheck chipB -> leaves ONLY custom text
  text = toggleCritiquePromptText(text, chipB, false)
  assert.strictEqual(text, 'Focus slide 3 on Kenya.')

  console.log('PASS: refine-guard.test.ts (grounding snapshot + tag directives + regression guard + 1-click Undo + writing refine + chip toggle)')
} finally {
  rmSync(tempDir, { recursive: true, force: true })
}

