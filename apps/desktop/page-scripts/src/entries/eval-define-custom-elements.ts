/**
 * Entry: (eval only) define the saved page's custom elements. Compiled to `PAGE_EVAL_DEFINE_CUSTOM_ELEMENTS` and run as `<module>.run()` by
 * `DEFINE_CUSTOM_ELEMENTS` (eval/case-pages.ts), inside a `<script>` tag.
 */
import { defineCustomElements } from '../eval/define-custom-elements'

export function run(): void {
  defineCustomElements()
}
