/**
 * The one in-page field extractor. Walks the rendered page in reading order and returns a JSON
 * string: `documentText` with inline `[[INPUT …]]` / `[[RADIO …]]` / `[[FIGURE …]]` markers, the
 * answer fields (stamped `data-af-id` on the page), figures, per-question submit groups, the page's
 * own instructions, `contentText` (the same text without page chrome), and structural flags. Read
 * by `browser/step-submit.ts` as `DomPageSnapshot`.
 */
import { afScanEmbeddedFrames } from '../shared/embedded-frames'
import { createContext, type FieldExtractorArgs } from './context'
import { pageInstructionsText } from './instructions'
import { findStepGroups } from './step-groups'
import { clearTags, walk } from './walk'

function tidy(parts: string[]): string {
  return parts
    .join('')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** The parts outside every range; the walk notes its ranges in order and never one inside another. */
function outsideRanges(parts: string[], ranges: Array<[number, number]>): string[] {
  const kept: string[] = []
  let r = 0
  for (let i = 0; i < parts.length; i++) {
    while (r < ranges.length && i >= ranges[r][1]) r++
    if (r < ranges.length && i >= ranges[r][0]) continue
    kept.push(parts[i])
  }
  return kept
}

export function extractFields(args: FieldExtractorArgs): string {
  const ctx = createContext(args)

  clearTags(document)
  walk(ctx, document.body || document.documentElement)

  const groups = findStepGroups(ctx, document)
  const pageInstructions = pageInstructionsText(groups.questionBoxes, groups.fieldRepEl, ctx.instructionsMax)

  const text = tidy(ctx.out)
  const content = ctx.chromeRanges.length ? tidy(outsideRanges(ctx.out, ctx.chromeRanges)) : text

  return JSON.stringify({
    url: location.href,
    title: document.title || '',
    documentText: text,
    contentText: content,
    fields: ctx.fields,
    figures: ctx.figures,
    totalControlsOnPage: ctx.totalControls,
    alreadyAnsweredCount: ctx.alreadyAnswered,
    answeredControls: ctx.answeredControls,
    stepSubmitGroups: groups.stepSubmitGroups,
    pageInstructions: pageInstructions || undefined,
    hasFinalSubmit: groups.hasFinalSubmit,
    hasFileUpload: Boolean(document.querySelector('input[type="file"]')),
    hasTimer: Boolean(document.querySelector('[role="timer"]')),
    paymentFieldCount: ctx.paymentFieldCount,
    embeddedFrames: (function () {
      try {
        return afScanEmbeddedFrames()
      } catch (e) {
        return undefined
      }
    })()
  })
}
