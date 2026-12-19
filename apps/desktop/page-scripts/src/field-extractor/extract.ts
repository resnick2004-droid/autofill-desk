/**
 * The one in-page field extractor. Walks the rendered page in reading order and returns a JSON
 * string: `documentText` with inline `[[INPUT …]]` / `[[RADIO …]]` / `[[FIGURE …]]` markers, the
 * answer fields (stamped `data-af-id` on the page), figures, per-question submit groups, the page's
 * own instructions, and structural flags. Read by `browser/step-submit.ts` as `DomPageSnapshot`.
 */
import { afScanEmbeddedFrames } from '../shared/embedded-frames'
import { createContext, type FieldExtractorArgs } from './context'
import { pageInstructionsText } from './instructions'
import { findStepGroups } from './step-groups'
import { clearTags, walk } from './walk'

export function extractFields(args: FieldExtractorArgs): string {
  const ctx = createContext(args)

  clearTags(document)
  walk(ctx, document.body || document.documentElement)

  const groups = findStepGroups(ctx, document)
  const pageInstructions = pageInstructionsText(groups.questionBoxes, groups.fieldRepEl, ctx.instructionsMax)

  const text = ctx.out
    .join('')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()

  return JSON.stringify({
    url: location.href,
    title: document.title || '',
    documentText: text,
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
