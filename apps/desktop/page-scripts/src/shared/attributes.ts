/**
 * The attributes the page scripts stamp on a page and read back (one source of truth for every
 * script in this package).
 */

/** Every answer control the field extractor offers; the writer scripts find their target by it. */
export const AF_ID_ATTR = 'data-af-id'

/** Every control the action map lists (`E1`, `E2`, …); the click script finds its target by it. */
export const AF_NAV_ATTR = 'data-af-nav'

/** A question block's submit control (its group id), stamped by the field extractor. */
export const AF_QSUBMIT_ATTR = 'data-af-qsubmit'

/** That control's scope (`question` / `page`), stamped by the field extractor, read by the action map. */
export const AF_QSCOPE_ATTR = 'data-af-qscope'

/** Text the app wrote: a tab holding it unsaved is never navigated away (browser/page-dialog.ts). */
export const AF_WRITTEN_ATTR = 'data-af-written'
