/**
 * The answer fields the app sees in one of its own browser tabs, for the dev harness
 * (`GET /browser/tab-fields`, dev-harness.ts). The in-page code is the page-script package's
 * `tab-fields` entry (page-scripts/src/browser/tab-fields.ts): it reads the controls the app's own
 * last read stamped, and never stamps, types or clicks. Values are cut to their first 60 characters
 * in the page; nothing longer leaves it.
 */
import { PAGE_TAB_FIELDS } from './page-bundle.generated'
import { pageScriptCall } from './page-script-call'

export interface TabFieldsReport {
  url: string
  title: string
  /** False when the app has not read this page yet (no field of it is stamped) */
  stamped: boolean
  fields: Array<{
    id: string
    label: string
    kind: string
    richText: boolean
    textLength: number
    /** The first 60 characters of the field's text, never more */
    preview: string
    writtenByApp: boolean
    blocks?: { paragraphs: number; listItems: number; links: number }
    rawMarkdown?: boolean
  }>
}

export function buildTabFieldsScript(): string {
  return pageScriptCall(PAGE_TAB_FIELDS)
}

/** Reads the page script's answer; null when it is not the report's shape. */
export function parseTabFieldsReport(raw: string): TabFieldsReport | null {
  try {
    const v = JSON.parse(raw) as TabFieldsReport
    if (!v || typeof v !== 'object' || !Array.isArray(v.fields)) return null
    return {
      url: String(v.url || ''),
      title: String(v.title || ''),
      stamped: Boolean(v.stamped),
      fields: v.fields.map((f) => ({ ...f, preview: String(f.preview || '').slice(0, 60) }))
    }
  } catch {
    return null
  }
}
