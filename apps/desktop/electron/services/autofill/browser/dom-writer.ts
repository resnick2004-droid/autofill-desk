import { ACCENT_RGB, DEFAULT_VISUAL, type DomAnswerAction, type DomVisualConfig } from './types'
import { hasFormatting, markupPlainText, parseMarkup, type MarkupBlock } from '../format/markup'
import { pageScriptCall } from './page-script-call'
import {
  PAGE_DOM_FILLER,
  PAGE_SINGLE_FIELD_ANIMATE,
  PAGE_SINGLE_FIELD_ASYNC,
  PAGE_SINGLE_FIELD_VERIFY
} from './page-bundle.generated'

/**
 * Applies answers to the controls the field extractor stamped (`data-af-id`), inside the locked tab,
 * through React/Vue/Angular-safe native setters and the events a student would cause, and reads each
 * back. The in-page code is TypeScript in the page-script package (apps/desktop/page-scripts/src:
 * `writer/` modules, entries `dom-filler`, `single-field-async`, `single-field-animate`,
 * `single-field-verify`), compiled to the `PAGE_…` constants of page-bundle.generated.ts. This module
 * reads the writer's markup once (in Node) and passes everything as a JSON literal.
 *
 * Rich-text (contenteditable) boxes: with `rich` blocks the page builds the box's own elements
 * (paragraphs, headings, lists, emphasis, links, tables) node by node — never innerHTML. Without
 * them: blank-line-separated paragraphs become <p> elements so a multi-paragraph post doesn't
 * collapse into one block; single-line text stays plain.
 */

/**
 * A text answer with the writer's markup read once (format/markup.ts): `rich` is what a rich-text box
 * is built from, `plain` what the typing animation shows. Absent when the text has no formatting
 * or cannot be carried faithfully; plain boxes (textarea, input) always take `value` as it is.
 */
type RichAnswer = DomAnswerAction & { rich?: MarkupBlock[]; plain?: string }

function withRich(answer: DomAnswerAction): RichAnswer {
  if (answer.action !== 'fill' || typeof answer.value !== 'string' || !answer.value) return answer
  const blocks = parseMarkup(answer.value)
  if (!blocks || blocks.length === 0 || !hasFormatting(blocks, answer.value)) return answer
  return { ...answer, rich: blocks, plain: markupPlainText(blocks) }
}

/**
 * The texts a write puts on the page for a text answer: the value as written (a plain box takes it
 * as it is) and, when it has formatting, what a rich-text box shows. Empty for choices. (The save
 * watch looks for these in the page's own requests: browser/save-watch.ts.)
 */
export function writtenTexts(answer: DomAnswerAction): string[] {
  if (answer.action !== 'fill' || typeof answer.value !== 'string' || !answer.value) return []
  const rich = withRich(answer)
  return rich.plain && rich.plain !== answer.value ? [answer.value, rich.plain] : [answer.value]
}

/** The visual settings as the page reads them (page-scripts/src/writer/visual.ts VisualArgs). */
function visualArgs(visual: DomVisualConfig = DEFAULT_VISUAL): { speed: string; showGlow: boolean; scrollToField: boolean; rgb: string } {
  const rgb = ACCENT_RGB[visual.accent] || ACCENT_RGB.blue
  return {
    speed: visual.speed,
    showGlow: visual.showGlow,
    scrollToField: visual.scrollToField,
    rgb
  }
}

/** Writes every answer at once (no animation); returns the DomFillReport JSON `{filled, failed}`. */
export function buildFillerScript(answers: DomAnswerAction[]): string {
  return pageScriptCall(PAGE_DOM_FILLER, { actions: answers.map(withRich) })
}

/**
 * Async in-page animated single-field filler for Electron's built-in AutoFill Browser
 * (where executeJavaScript natively awaits the returned Promise).
 */
export function buildSingleFieldAsyncScript(
  answer: DomAnswerAction,
  visual: DomVisualConfig = DEFAULT_VISUAL
): string {
  return pageScriptCall(PAGE_SINGLE_FIELD_ASYNC, { item: withRich(answer), vis: visualArgs(visual) })
}

/**
 * Synchronous starter script for external macOS Chrome/Safari (AppleScript doesn't await Promises).
 * Schedules the smooth glow + character-by-character typing inside the page and returns the exact
 * animation duration in ms so Node waits and then calls buildSingleFieldVerifyScript.
 */
export function buildSingleFieldAnimateStartScript(
  answer: DomAnswerAction,
  visual: DomVisualConfig = DEFAULT_VISUAL
): string {
  return pageScriptCall(PAGE_SINGLE_FIELD_ANIMATE, { item: withRich(answer), vis: visualArgs(visual) })
}

/** Reads one written field back (DomSingleFillResult JSON). */
export function buildSingleFieldVerifyScript(answer: DomAnswerAction): string {
  return pageScriptCall(PAGE_SINGLE_FIELD_VERIFY, { item: answer })
}
