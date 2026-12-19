/**
 * A control whose only job is to send a changing request to the page's own site, told from
 * structure (HTTP semantics, any language, no label read):
 *
 *  - a link or button that declares a method other than GET on itself (`data-method` whose value is
 *    not `get`; `formmethod="post"` on a submit control), or
 *  - the submit control of a POST form that holds no field the student fills or chooses — only
 *    hidden inputs and submit / reset / button controls (a "button form": its only content is the
 *    request it sends) — and that is not the page's wrapper,
 *
 * and whose target — the link's address, the control's `formaction`, the form's `action`, else the
 * page's own address — is on the same registrable site as the page. Clicking it changes something
 * on that site (starts an attempt, marks, joins, deletes…) whatever it is called.
 *
 * Not judged here: a target on another site (a hand-off to an outside tool — a tool launch is such
 * a form), a GET form, a form with fields the student fills (`shared/answer-post.ts` judges a POST
 * form that holds answer fields; a whole-page POST form with visible fields keeps its buttons as they
 * were), a control of no form that declares nothing, and a form that wraps the page (`wrapsPage`):
 * older server frameworks put the whole page — banner, menus, content — inside one POST form and act
 * through script, so a button in it says nothing by being a submit control (seen on a real homework
 * tool: its "current / past" view switch).
 */
import { afSameSite } from './site'

/** Input types that are no field the student fills or chooses. */
const NOT_A_FIELD_INPUT = ['hidden', 'submit', 'reset', 'button', 'image']
/** Form-associated elements that hold no answer. */
const NOT_A_FIELD_TAG = ['BUTTON', 'FIELDSET', 'OUTPUT', 'OBJECT']
/** Editable regions and answer widgets inside a form: fields too. */
const WIDGET_FIELD_SEL =
  '[contenteditable="true"], [contenteditable=""], [role="textbox"], [role="radio"], [role="checkbox"], [role="combobox"], [role="listbox"], [role="slider"], [role="spinbutton"], [role="switch"]'

function isSubmitControl(el: Element): boolean {
  const tag = el.tagName
  const type = String(el.getAttribute('type') || '').toLowerCase()
  return (tag === 'BUTTON' && (type === '' || type === 'submit')) || (tag === 'INPUT' && (type === 'submit' || type === 'image'))
}

/** The page's own address: the document's, or its base for a frame with no address of its own. */
function pageAddress(doc: Document): string {
  const own = String(doc.URL || '')
  return /^https?:/i.test(own) ? own : String(doc.baseURI || own)
}

function resolve(raw: string | null | undefined, doc: Document): string {
  const v = String(raw == null ? '' : raw).trim()
  if (!v) return pageAddress(doc)
  try {
    return new URL(v, doc.baseURI || pageAddress(doc)).href
  } catch (e) {
    return ''
  }
}

/** Where a submit control sends its form: `formaction`, then the form's `action`, then the page. */
function formTarget(el: Element, form: HTMLFormElement | null, doc: Document): string {
  const own = el.getAttribute('formaction')
  if (own != null && own.trim()) return resolve(own, doc)
  return resolve(form ? form.getAttribute('action') : '', doc)
}

/** A POST form whose fields are only hidden inputs and buttons. */
function isButtonForm(form: HTMLFormElement, el: Element): boolean {
  const ctl: ArrayLike<Element> = form.elements || []
  for (let i = 0; i < ctl.length; i++) {
    const c = ctl[i]
    if (c === el) continue
    if (NOT_A_FIELD_TAG.indexOf(c.tagName) !== -1) continue
    if (c.tagName === 'INPUT') {
      const t = String((c as HTMLInputElement).type || c.getAttribute('type') || 'text').toLowerCase()
      if (NOT_A_FIELD_INPUT.indexOf(t) !== -1) continue
    }
    return false
  }
  return !(form.querySelector && form.querySelector(WIDGET_FIELD_SEL))
}

/** Landmarks of a page's frame: a form that holds one holds the page, not one request. */
const LANDMARK_SEL =
  'header, nav, main, footer, aside, [role="banner"], [role="navigation"], [role="main"], [role="contentinfo"], [role="complementary"], [role="search"]'
/** A page with at least this many links has enough of them to say where its links sit. */
const WRAP_MIN_PAGE_LINKS = 4

/**
 * The form wraps the page instead of holding one request: it contains a landmark, or more than half
 * of the page's links (asked only of a page with several links: a bare confirmation page whose form
 * holds its one "Cancel" link is still a button form).
 */
function wrapsPage(form: HTMLFormElement, doc: Document): boolean {
  if (form.querySelector && form.querySelector(LANDMARK_SEL)) return true
  const all = doc.querySelectorAll('a[href]').length
  if (all < WRAP_MIN_PAGE_LINKS) return false
  return form.querySelectorAll('a[href]').length * 2 > all
}

export function afSendsChange(el: Element | null | undefined): boolean {
  try {
    if (!el || el.nodeType !== 1) return false
    const doc = el.ownerDocument || document
    const page = pageAddress(doc)
    // 1. A method declared on the control itself
    const declared = String(el.getAttribute('data-method') || '').trim().toLowerCase()
    if (declared && declared !== 'get') {
      const href = el.tagName === 'A' ? el.getAttribute('href') : null
      return afSameSite(resolve(href, doc), page)
    }
    if (!isSubmitControl(el)) return false
    const form = (el as HTMLButtonElement).form || null
    const ownMethod = String(el.getAttribute('formmethod') || '').trim().toLowerCase()
    if (ownMethod === 'post') return afSameSite(formTarget(el, form, doc), page)
    // 2. The submit control of a button form
    if (!form || ownMethod) return false
    const method = String(form.getAttribute('method') || 'get').trim().toLowerCase()
    if (method !== 'post') return false
    if (!isButtonForm(form, el) || wrapsPage(form, doc)) return false
    return afSameSite(formTarget(el, form, doc), page)
  } catch (e) {
    return false
  }
}
