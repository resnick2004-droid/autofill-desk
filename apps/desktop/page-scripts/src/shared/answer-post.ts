/**
 * A control that sends answers, told from structure (HTTP semantics, any language): the submit
 * control of a form whose method is POST and which holds a field the student can fill. Clicking it
 * sends what is in those fields whatever its label says ("Next", "Continue", an arrow), so it saves.
 * A GET form (a search, a filter) and a control with no form are not judged here.
 */
export function afPostSendsAnswers(el: Element | null | undefined): boolean {
  try {
    if (!el || el.nodeType !== 1) return false
    const tag = el.tagName
    const type = String(el.getAttribute('type') || '').toLowerCase()
    const submits = (tag === 'BUTTON' && (type === '' || type === 'submit')) || (tag === 'INPUT' && (type === 'submit' || type === 'image'))
    if (!submits) return false
    const f = (el as HTMLButtonElement).form || null
    if (!f) return false
    const method = String(el.getAttribute('formmethod') || f.getAttribute('method') || 'get').toLowerCase()
    if (method !== 'post') return false
    const ctl: ArrayLike<Element> = f.elements || []
    for (let i = 0; i < ctl.length; i++) {
      const c = ctl[i] as HTMLInputElement
      if (c === el || c.disabled) continue
      if (c.tagName === 'TEXTAREA' || c.tagName === 'SELECT') return true
      if (c.tagName === 'INPUT') {
        const t = String(c.type || 'text').toLowerCase()
        if (t === 'hidden' || t === 'submit' || t === 'button' || t === 'reset' || t === 'image' || t === 'search') continue
        return true
      }
    }
    return Boolean(f.querySelector && f.querySelector('[contenteditable="true"], [contenteditable=""]'))
  } catch (e) {
    return false
  }
}
