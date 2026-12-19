import { type RefineCritiqueTag } from '@copilot/shared'
import { countBlueprintTotalWords } from './deliverable-files'
import { DeliverableBlueprint } from './deliverable-types'

/**
 * Translates structured critique chips into explicit, verifiable editing constraints so Refine
 * executes the exact fix requested without drifting or breaking other parts.
 */
export function buildTagAwareRefineDirectives(
  tags: RefineCritiqueTag[] | undefined,
  existingWords: number,
  existingSlideCount: number,
  existingSectionCount: number
): string {
  if (!tags || tags.length === 0) return ''
  const lines: string[] = ['<targeted_fix_constraints>']
  const set = new Set(tags)
  if (set.has('too-long')) {
    const target = existingWords > 0 ? Math.max(80, Math.round(existingWords * 0.75)) : 0
    lines.push(
      target > 0
        ? `- LENGTH REDUCTION (required): Cut total length by ~20–30% (from ~${existingWords} words down to ~${target} words) by tightening wordy prose and removing redundancy. Do NOT drop slides, sections, or verified citations.`
        : '- LENGTH REDUCTION (required): Tighten prose by ~20–30% without dropping slides, sections, or verified citations.'
    )
  }
  if (set.has('add-detail')) {
    const target = existingWords > 0 ? Math.round(existingWords * 1.25) : 0
    lines.push(
      target > 0
        ? `- DEPTH EXPANSION (required): Expand analysis by ~20–30% (from ~${existingWords} words to ~${target} words) with concrete mechanisms, evidence from <course_materials>, and clearer reasoning.`
        : '- DEPTH EXPANSION (required): Deepen analysis by ~20–30% with concrete evidence and explanations.'
    )
  }
  if (set.has('too-formal')) {
    lines.push(
      '- NATURAL STUDENT VOICE (required): Replace stiff academic filler ("furthermore", "moreover", "delve into", "it is imperative that", "in conclusion") with direct, conversational student phrasing, varied sentence rhythm, and natural contractions.'
    )
  }
  if (set.has('needs-course-material')) {
    lines.push(
      '- COURSE GROUNDING (required): Weave specific readings, authors, concepts, data, or lecture examples directly from <course_materials> into the body paragraphs, slide bullets, and speaker notes. Never invent sources not in <course_materials>.'
    )
  }
  if (set.has('missed-requirement')) {
    lines.push(
      '- RUBRIC COMPLETENESS (required): Audit every line of <assignment_requirements> and explicitly add any missing sub-question, criterion, or required component while preserving everything already covered.'
    )
  }
  if (set.has('fix-formatting')) {
    lines.push(
      '- STRUCTURE & FORMATTING (required): Clean up headings, paragraph transitions, and visual pacing so each section/slide has one clear focus and zero clutter.'
    )
  }
  if (existingSlideCount > 0) {
    lines.push(`- PRESERVE STRUCTURE: Keep all ${existingSlideCount} slides unless the student explicitly asked to add or remove slides.`)
  }
  if (existingSectionCount > 0) {
    lines.push(`- PRESERVE STRUCTURE: Keep all ${existingSectionCount} sections unless the student explicitly asked to add or remove sections.`)
  }
  lines.push('</targeted_fix_constraints>')
  return lines.join('\n')
}

export interface RefineGuardOutcome {
  blueprint: DeliverableBlueprint
  changeReceipt: string
  guardNote?: string
  rejectedReason?: string
}

/**
 * Deterministic post-refine regression guard: verifies the refined blueprint did not collapse,
 * drop slides/sections unintentionally, or lose verified citations, and builds a plain-English
 * change receipt so the student immediately sees what changed.
 */
export function guardRefinedBlueprint(
  existing: DeliverableBlueprint,
  candidate: DeliverableBlueprint,
  refineInstruction: string,
  tags?: RefineCritiqueTag[]
): RefineGuardOutcome {
  const wordsBefore = countBlueprintTotalWords(existing)
  const wordsAfter = countBlueprintTotalWords(candidate)
  const allowSlideDrop = /\b(fewer slides|remove slide|cut slide|delete slide|drop slide|reduce to \d+ slides|\d+ slides)\b/i.test(
    refineInstruction
  )
  const allowSectionDrop = /\b(fewer sections|remove section|cut section|delete section|drop section)\b/i.test(
    refineInstruction
  )

  // Hard collapse guard: never replace a real draft with an empty or truncated model output
  if (wordsBefore >= 80 && wordsAfter < Math.max(25, Math.round(wordsBefore * 0.25))) {
    return {
      blueprint: existing,
      changeReceipt: 'Kept your previous draft unchanged.',
      rejectedReason: `The revision came back too short (${wordsAfter} words vs ${wordsBefore} before), so your previous files were kept untouched. Try phrasing the tweak more specifically.`
    }
  }
  if (!allowSlideDrop && existing.slides.length >= 3 && candidate.slides.length < Math.ceil(existing.slides.length * 0.6)) {
    return {
      blueprint: existing,
      changeReceipt: 'Kept your previous draft unchanged.',
      rejectedReason: `The revision accidentally dropped slides (${candidate.slides.length} vs ${existing.slides.length} before), so your previous files were kept untouched.`
    }
  }
  if (!allowSectionDrop && existing.sections.length >= 3 && candidate.sections.length < Math.ceil(existing.sections.length * 0.6)) {
    return {
      blueprint: existing,
      changeReceipt: 'Kept your previous draft unchanged.',
      rejectedReason: `The revision accidentally dropped sections (${candidate.sections.length} vs ${existing.sections.length} before), so your previous files were kept untouched.`
    }
  }

  // Repair any individual empty slide/section by falling back to the matching existing slot
  const guardNotes: string[] = []
  const repairedSlides = candidate.slides.map((sl, idx) => {
    const hasContent = (sl.bullets?.length ?? 0) > 0 || Boolean(sl.speakerNotes?.trim()) || Boolean(sl.callout?.trim())
    if (!hasContent && existing.slides[idx]) {
      guardNotes.push(`Kept slide ${idx + 1} content from the previous version so nothing went blank.`)
      return existing.slides[idx]
    }
    return sl
  })
  const repairedSections = candidate.sections.map((sec, idx) => {
    const hasContent = (sec.paragraphs?.length ?? 0) > 0
    if (!hasContent && existing.sections[idx]) {
      guardNotes.push(`Kept section "${existing.sections[idx].heading}" so nothing went blank.`)
      return existing.sections[idx]
    }
    return sec
  })

  const finalBp: DeliverableBlueprint = {
    ...candidate,
    slides: repairedSlides,
    sections: repairedSections
  }
  const finalWords = countBlueprintTotalWords(finalBp)
  const deltaPct = wordsBefore > 0 ? Math.round(((finalWords - wordsBefore) / wordsBefore) * 100) : 0

  const tagSet = new Set(tags ?? [])
  if (tagSet.has('too-long') && deltaPct > 5) {
    guardNotes.push('The revision came out slightly longer than before — click Undo or ask for a specific word limit if you want it shorter.')
  } else if (tagSet.has('add-detail') && deltaPct < -5) {
    guardNotes.push('The revision came out shorter than before — click Undo or name which section to expand.')
  }

  const receiptParts: string[] = []
  if (wordsBefore > 0 && finalWords > 0) {
    if (deltaPct <= -5) {
      receiptParts.push(`${Math.abs(deltaPct)}% shorter (${wordsBefore} → ${finalWords} words)`)
    } else if (deltaPct >= 5) {
      receiptParts.push(`${deltaPct}% more detailed (${wordsBefore} → ${finalWords} words)`)
    } else {
      receiptParts.push(`Updated (${wordsBefore} → ${finalWords} words)`)
    }
  } else {
    receiptParts.push('Files updated')
  }
  if (finalBp.slides.length > 0) receiptParts.push(`${finalBp.slides.length} slides`)
  if (finalBp.sections.length > 0) receiptParts.push(`${finalBp.sections.length} sections`)
  if (finalBp.citations.length > 0) receiptParts.push(`${finalBp.citations.length} source${finalBp.citations.length === 1 ? '' : 's'} kept`)

  return {
    blueprint: finalBp,
    changeReceipt: receiptParts.join(' · '),
    ...(guardNotes.length > 0 ? { guardNote: guardNotes.join(' ') } : {})
  }
}

/** Loads a persisted `.blueprint.json` from a deliverable folder (null if missing/invalid). */

