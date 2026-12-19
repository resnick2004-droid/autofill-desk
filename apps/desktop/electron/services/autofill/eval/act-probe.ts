/**
 * Read-only diagnosis of a saved after-click state in the eval item tab (eval/runner.ts logs it after
 * each replayed click). It answers "the editor's frame is back and editable — why doesn't the product
 * see it?" with counts, sizes and rule names only: no page text, labels, ids or addresses.
 *
 * The walk verdict mirrors the product extractor's own skip rules (browser/dom-extractor.ts: `walk`,
 * `isHidden`, `handleControl`, the contenteditable branch), applied to the DOM parent chain the
 * extractor follows (light DOM parents, then the shadow host). The product's verdict comes from
 * running the product extractor itself and the same snapshot filters `recaptureBrowserDomSnapshot`
 * applies; running it only re-tags fields, which the product's next extraction clears and redoes.
 */
import { buildExtractorScript } from '../browser/dom-extractor'
import { PAGE_EVAL_ACT_PROBE } from '../browser/page-bundle.generated'
import { pageScriptCall } from '../browser/page-script-call'
import type { DomFieldDescriptor, DomPageSnapshot } from '../browser/types'
import { stripNonAnswerControls } from '../portal/safety/non-answer-controls'
import { findWritingEditor } from '../portal/writing/open-writing'
import { stripSelfTrackingControls } from '../portal/safety/self-tracking'
import type { ActServing } from './case-pages'

/**
 * In-page probe (single expression returning JSON). Rule names match the extractor's checks. In-page
 * code: page-scripts/src/eval/act-probe.ts (entry `eval-act-probe`).
 */
export const ACT_STATE_PROBE = pageScriptCall(PAGE_EVAL_ACT_PROBE)

interface ProbeDetail {
  frame: string
  frameDisplay: string
  frameVisibility: string
  body: string
  innerChars: number
  textChars: number
  ancestors: number
  hosts: number
  undefinedCustom: number
  marked: number
  stop: { depth: number; rule: string; custom: boolean; undef: boolean; marked: boolean; isFrame: boolean } | null
  bodyRule: string
}

const kindCounts = (fields: DomFieldDescriptor[]): string => {
  const by = new Map<string, number>()
  for (const f of fields) by.set(f.kind, (by.get(f.kind) ?? 0) + 1)
  return by.size ? [...by].map(([k, n]) => `${k} ${n}`).join(', ') : 'none'
}

/** One verdict per editable frame body: where the extractor's walk stops, or why the body is no field. */
function frameVerdict(d: ProbeDetail, i: number): string {
  const where = d.stop
    ? `walker stops ${d.stop.isFrame ? 'at the frame element' : `at ancestor ${d.stop.depth} of ${d.ancestors}`}` +
      `${d.stop.custom ? ` (custom element${d.stop.undef ? ', not defined' : ''})` : ''}${d.stop.marked ? ' (capture hidden mark)' : ''}: ${d.stop.rule}`
    : d.bodyRule
      ? `walker reaches the body; not a field: ${d.bodyRule}`
      : 'walker reaches the body; field expected'
  return (
    `editor frame ${i + 1}: frame ${d.frame} (${d.frameDisplay}, ${d.frameVisibility}), body ${d.body}, ` +
    `text ${d.innerChars}/${d.textChars} chars (rendered/all), ${d.ancestors} ancestor(s) across ${d.hosts} shadow host(s), ` +
    `${d.undefinedCustom} undefined custom element(s), ${d.marked} hidden mark(s); ${where}`
  )
}

/** The act-state line: frames put back, what the tab holds, per-frame walk verdicts, the product's fields. */
export async function describeActState(exec: (js: string) => Promise<string>, serving: ActServing): Promise<string> {
  const { saved, injected, framesInPage } = serving.inline
  const parts: string[] = [
    saved ? `${injected}/${saved} saved frame(s) put back (${framesInPage < 0 ? '?' : framesInPage} frame tag(s) in the page)` : 'no saved frames without an address'
  ]
  try {
    const r = JSON.parse((await exec(ACT_STATE_PROBE)) || '{}') as {
      frames?: number
      readable?: number
      editableBodies?: number
      editableElements?: number
      roots?: number
      details?: ProbeDetail[]
    }
    parts.push(
      `tab: ${r.frames ?? 0} frame(s), ${r.readable ?? 0} readable, ${r.editableBodies ?? 0} editable frame bod(ies), ${r.editableElements ?? 0} other editable element(s), ${r.roots ?? 0} shadow root(s)`
    )
    for (const [i, d] of (r.details ?? []).entries()) parts.push(frameVerdict(d, i))
  } catch {
    parts.push('tab not readable')
  }
  try {
    const raw = JSON.parse((await exec(buildExtractorScript())) || '{}') as { fields?: DomFieldDescriptor[] }
    const fields = Array.isArray(raw.fields) ? raw.fields : []
    const snap = stripSelfTrackingControls(stripNonAnswerControls({ fields, documentText: '', title: '', url: '' } as unknown as DomPageSnapshot))
    parts.push(
      `product extractor: ${kindCounts(fields)}; after its filters: ${kindCounts(snap.fields)}; writing editor found: ${findWritingEditor(snap.fields) ? 'yes' : 'no'}`
    )
  } catch {
    parts.push('product extractor: not run')
  }
  return parts.join('; ')
}
