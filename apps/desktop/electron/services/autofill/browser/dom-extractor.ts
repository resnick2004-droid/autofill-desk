import { PAGE_FIELD_EXTRACTOR } from './page-bundle.generated'

/**
 * The one in-page extractor: a self-contained expression returning a JSON string (it also runs
 * through AppleScript). Walks the rendered page in reading order and writes `documentText` with
 * inline `[[INPUT …]]` / `[[RADIO …]]` / `[[FIGURE …]]` markers.
 *
 * The in-page code is real TypeScript in the page-script package (apps/desktop/page-scripts/src,
 * entry `entries/field-extractor.ts`, logic in `field-extractor/`), compiled to
 * `PAGE_FIELD_EXTRACTOR` in page-bundle.generated.ts (`npm run build:page-scripts`). This module
 * only adds the arguments, as a JSON literal.
 *
 * Accessible descriptions (structure first, no keyword rules): a control's description is the text
 * of the elements its `aria-describedby` / `aria-details` name (ids resolved in the control's own
 * root, read even when the referenced element is hidden, as the accessibility standard does), plus
 * its `title` when that differs from its label. An image's description is the same references, the
 * references of the one-image `figure` that holds it, and that figure's rendered `figcaption`. Both appear on the marker as
 * `description="…"`, bounded by DESCRIPTION_MAX_CHARS. Hidden text that nothing references stays
 * out; no description is read from a control.
 *
 * Page instructions: when the page has question blocks (per-question submit groups; without them,
 * the field-holding branches of the fields' nearest common container and the siblings built like
 * them), the rendered text of the page's main content outside every block and outside navigation / banner / footer /
 * complementary / search landmarks is returned as `pageInstructions` (bounded by
 * PAGE_INSTRUCTIONS_MAX_CHARS); the solver carries it into every answer call. Hidden there means
 * hidden from the accessibility tree (display, visibility, `hidden`, `inert`, `aria-hidden`):
 * opacity alone does not hide it, so a panel caught before its opening animation ran is read.
 *
 * Page chrome: the same walk notes what it reads inside page chrome (page-scripts/src/shared/chrome.ts:
 * navigation and search landmarks, the page's own header and footer, bars and menus of commands, an
 * editor's own frame), through shadow roots and frames, and returns the text without it as
 * `contentText`. `documentText` is unchanged and still holds the chrome.
 */

/** Upper bound of one accessible description (a control's or an image's), in characters. */
export const DESCRIPTION_MAX_CHARS = 2000
/** Upper bound of the page's own instructions text carried into every answer call, in characters. */
export const PAGE_INSTRUCTIONS_MAX_CHARS = 4000

export function buildExtractorScript(idPrefix = 'af'): string {
  const safePrefix = idPrefix.replace(/[^a-zA-Z0-9_]/g, '') || 'af'
  const args = { idPrefix: safePrefix, descriptionMax: DESCRIPTION_MAX_CHARS, instructionsMax: PAGE_INSTRUCTIONS_MAX_CHARS }
  return `${PAGE_FIELD_EXTRACTOR}.run(${JSON.stringify(args)})`
}

/**
 * Applies Gemini's answers directly to the tagged DOM elements inside the locked tab,
 * using React/Vue/Angular-safe native setters + event dispatching, and verifies each
 * change by reading the DOM back.
 */
