/**
 * Entry (eval only): the standard ARIA widget behaviour given to a saved page that runs no script of
 * its own. Compiled to `PAGE_EVAL_ARIA_BEHAVIOUR` and appended to the eval's item-tab pages as
 * `<module>.run()` (eval/case-pages.ts `ARIA_WIDGET_BEHAVIOUR`).
 */
export { run } from '../eval/aria-behaviour'
