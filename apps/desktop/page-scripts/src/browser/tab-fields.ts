/**
 * What the app sees as answer fields on a page, for the dev harness's `GET /browser/tab-fields`
 * (electron/.../dev-harness.ts): the controls the app's own last read stamped (`data-af-id`, light
 * DOM, open shadow roots, same-origin frames) and the ones it wrote into (`data-af-written`). A read
 * made after a fill takes the stamp off a box that now holds text (it is no longer a field to
 * fill), so the written mark is what still names it. Reads only: nothing is stamped, typed or clicked.
 *
 * Per field: its label (the extractor's own label rule), its kind, whether it is a rich-text box,
 * the length of its text, the first 60 characters (never more), and for a rich-text box the counts of
 * its block elements (paragraphs, list items, links) and whether its text still shows the writer's
 * markdown marks (a sign the box got the raw text instead of its formatting).
 */
import { createContext } from '../field-extractor/context'
import { getLabelText } from '../field-extractor/labels'
import { collectOpenRoots } from '../portal/roots'
import { roleOf } from '../shared/aria'
import { AF_ID_ATTR, AF_WRITTEN_ATTR } from '../shared/attributes'

const PREVIEW_MAX = 60

export interface TabField {
  id: string
  label: string
  kind: string
  richText: boolean
  textLength: number
  preview: string
  writtenByApp: boolean
  blocks?: { paragraphs: number; listItems: number; links: number }
  rawMarkdown?: boolean
}

/** Marks a markdown writer leaves when its text is shown as typed: emphasis, headings, list bullets, links, code. */
const MARKDOWN_MARKS: RegExp[] = [
  /\*\*[^*\n]+\*\*/,
  /__[^_\n]+__/,
  /(^|\n)\s{0,3}#{1,6}\s+\S/,
  /(^|\n)\s{0,3}[-*+]\s+\S/,
  /\[[^\]\n]+\]\([^)\s]+\)/,
  /`[^`\n]+`/
]

function kindOf(el: Element): string {
  const tag = el.tagName
  if (tag === 'TEXTAREA') return 'textarea'
  if (tag === 'SELECT') return 'select'
  if (tag === 'INPUT') {
    const t = String((el as HTMLInputElement).type || 'text').toLowerCase()
    return t === 'radio' ? 'radio-group' : t === 'checkbox' ? 'checkbox' : 'text'
  }
  if ((el as HTMLElement).isContentEditable) return 'contenteditable'
  const role = roleOf(el)
  if (role === 'radio' || role === 'radiogroup') return 'radio-group'
  if (role === 'checkbox') return 'checkbox'
  if (role === 'listbox' || role === 'combobox' || role === 'option') return 'select'
  if (role === 'textbox') return 'text'
  return tag.toLowerCase()
}

function textOf(el: Element, rich: boolean): string {
  try {
    if (rich) return String((el as HTMLElement).innerText ?? el.textContent ?? '')
    const v = (el as HTMLInputElement).value
    return v == null ? String(el.textContent || '') : String(v)
  } catch (e) {
    return ''
  }
}

export function readTabFields(): string {
  const ctx = createContext({ idPrefix: 'af', descriptionMax: 0, instructionsMax: 0 })
  const fields: TabField[] = []
  const seen: { [id: string]: boolean } = {}
  const roots = collectOpenRoots()
  let stamped = false
  let unstamped = 0
  for (let r = 0; r < roots.length; r++) {
    let els: ArrayLike<Element> = []
    try {
      els = roots[r].querySelectorAll('[' + AF_ID_ATTR + '], [' + AF_WRITTEN_ATTR + ']')
    } catch (e) {}
    for (let i = 0; i < els.length; i++) {
      const el = els[i]
      const stamp = String(el.getAttribute(AF_ID_ATTR) || '')
      if (stamp) stamped = true
      const kind = kindOf(el)
      // The radios (and listbox options) of one group are stamped `<id>_<i>`: the group is one field.
      // A box the app wrote into that a later read no longer stamps is named by its place among those
      const id = !stamp ? 'written_' + ++unstamped : kind === 'radio-group' || roleOf(el) === 'option' ? stamp.replace(/_\d+$/, '') : stamp
      if (!id || seen[id]) continue
      seen[id] = true
      const rich = kind === 'contenteditable'
      const text = kind === 'radio-group' || kind === 'checkbox' ? '' : textOf(el, rich)
      let label = ''
      try {
        label = getLabelText(ctx, el)
      } catch (e) {}
      const field: TabField = {
        id,
        label: label.slice(0, 200),
        kind,
        richText: rich,
        textLength: text.length,
        preview: text.replace(/\s+/g, ' ').trim().slice(0, PREVIEW_MAX),
        writtenByApp: el.hasAttribute(AF_WRITTEN_ATTR)
      }
      if (rich) {
        field.blocks = {
          paragraphs: el.querySelectorAll('p').length,
          listItems: el.querySelectorAll('li').length,
          links: el.querySelectorAll('a[href]').length
        }
        field.rawMarkdown = MARKDOWN_MARKS.some((re) => re.test(text))
      }
      fields.push(field)
    }
  }
  return JSON.stringify({ url: location.href, title: document.title || '', stamped, fields })
}
