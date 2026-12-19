/**
 * Putting a field back as it was before the app wrote into it (browser/typing-save-watch.ts: a page
 * that sent a typed answer by itself is put back while the save watch still holds requests).
 *
 *  - `readFieldState`: before the write, the control's state as it is (text, chosen options, ticked
 *    boxes, an editable region's own markup) and whether the app's written mark was already on it;
 *    plus, for a choice, the chosen option's `value` attribute — what a page sends for it (the
 *    save watch looks for it in requests).
 *  - `restoreFieldState`: sets that state back through the same native setters and events the writer
 *    uses (a page's own model follows), takes the app's written mark off when it was not there
 *    before, and reads the control back. Read only besides that one control.
 *
 * Not restorable: a custom ARIA widget (its state is set by clicks on the page's own script, which
 * the app cannot replay backwards) — reported, never assumed.
 */
import { AF_WRITTEN_ATTR } from '../shared/attributes'
import { ariaWriteRole, isKeyOnlyTextbox } from './aria'
import { findById, fireEvents, isTextBox, matchOption, resolveTargetId, setNativeValue, type WriterItem } from './dom'

export type SavedFieldState =
  | { kind: 'text'; value: string; marked: boolean }
  | { kind: 'select'; selected: number[]; marked: boolean }
  | { kind: 'choice'; checked: boolean[]; marked: boolean }
  | { kind: 'rich'; html: string; marked: boolean }
  | { kind: 'none'; reason: string }

export interface FieldStateArgs {
  item: WriterItem
}

export interface FieldRestoreArgs {
  item: WriterItem
  saved: SavedFieldState
}

/** The radios that share the control's name in its form (or its root), in document order. */
function choiceGroup(el: any): any[] {
  if (el.type !== 'radio' || !el.name) return [el]
  const root = el.form || (el.getRootNode ? el.getRootNode() : el.ownerDocument)
  const all: any[] = Array.from(root.querySelectorAll ? root.querySelectorAll('input[type="radio"]') : [])
  const same = all.filter(function (r) {
    return r.name === el.name && (r.form || null) === (el.form || null)
  })
  return same.length > 0 ? same : [el]
}

function targetOf(item: WriterItem): any {
  return findById(document, resolveTargetId(item))
}

export function readFieldState(args: FieldStateArgs): string {
  try {
    const el = targetOf(args.item)
    if (!el) return JSON.stringify({ ok: false, reason: 'Element not found in DOM' })
    const marked = el.hasAttribute(AF_WRITTEN_ATTR)
    const tokens: string[] = []
    let saved: SavedFieldState
    const tag = el.tagName
    if (tag === 'SELECT') {
      const opts: any[] = Array.from(el.options || [])
      saved = { kind: 'select', selected: opts.map((o, i) => (o.selected ? i : -1)).filter((i) => i >= 0), marked: marked }
      const m = matchOption(el, args.item.value).match
      if (m && m.getAttribute('value') != null) tokens.push(String(m.getAttribute('value')))
    } else if (tag === 'INPUT' && (el.type === 'radio' || el.type === 'checkbox')) {
      saved = { kind: 'choice', checked: choiceGroup(el).map((r) => Boolean(r.checked)), marked: marked }
      if (el.getAttribute('value') != null) tokens.push(String(el.getAttribute('value')))
    } else if (tag === 'INPUT' || tag === 'TEXTAREA') {
      saved = { kind: 'text', value: String(el.value == null ? '' : el.value), marked: marked }
    } else if (ariaWriteRole(el) || isKeyOnlyTextbox(el)) {
      saved = { kind: 'none', reason: 'a custom widget the page sets on its own' }
    } else if (isTextBox(el)) {
      saved = { kind: 'rich', html: String(el.innerHTML || ''), marked: marked }
    } else {
      saved = { kind: 'none', reason: 'not a field the app can put back' }
    }
    return JSON.stringify({ ok: true, saved: saved, tokens: tokens })
  } catch (e) {
    return JSON.stringify({ ok: false, reason: String((e && (e as any).message) || e).slice(0, 120) })
  }
}

function unmark(el: any, marked: boolean): void {
  if (marked) return
  try {
    el.removeAttribute(AF_WRITTEN_ATTR)
  } catch (e) {}
}

export function restoreFieldState(args: FieldRestoreArgs): string {
  const saved = args.saved
  try {
    if (!saved || saved.kind === 'none') return JSON.stringify({ ok: false, reason: (saved && saved.kind === 'none' && saved.reason) || 'nothing to put back' })
    const el = targetOf(args.item)
    if (!el) return JSON.stringify({ ok: false, reason: 'the field is no longer on the page' })
    let ok = false
    if (saved.kind === 'text' && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA')) {
      setNativeValue(el, saved.value)
      fireEvents(el, ['input', 'change'])
      ok = String(el.value == null ? '' : el.value) === saved.value
      unmark(el, saved.marked)
    } else if (saved.kind === 'select' && el.tagName === 'SELECT') {
      const opts: any[] = Array.from(el.options || [])
      if (!el.multiple) {
        const want = saved.selected.length > 0 ? saved.selected[0] : -1
        el.selectedIndex = want
        fireEvents(el, ['input', 'change'])
        ok = el.selectedIndex === want
      } else {
        for (let i = 0; i < opts.length; i++) opts[i].selected = saved.selected.indexOf(i) !== -1
        fireEvents(el, ['input', 'change'])
        ok = opts.every((o, i) => Boolean(o.selected) === (saved.selected.indexOf(i) !== -1))
      }
      unmark(el, saved.marked)
    } else if (saved.kind === 'choice' && el.tagName === 'INPUT') {
      const group = choiceGroup(el)
      if (group.length !== saved.checked.length) return JSON.stringify({ ok: false, reason: 'the choices changed on the page' })
      // Untick first, then tick what was ticked: a radio group is never left with two marks
      for (let pass = 0; pass < 2; pass++) {
        for (let i = 0; i < group.length; i++) {
          const want = saved.checked[i]
          const r = group[i]
          if (Boolean(r.checked) === want || (pass === 0) === want) continue
          if (r.type === 'checkbox') r.click()
          else r.checked = want
          if (Boolean(r.checked) !== want) r.checked = want
          fireEvents(r, ['input', 'change'])
        }
      }
      ok = group.every((r, i) => Boolean(r.checked) === saved.checked[i])
      unmark(el, saved.marked)
    } else if (saved.kind === 'rich' && isTextBox(el)) {
      // The page's own markup from before the write (never the model's text)
      el.innerHTML = saved.html
      fireEvents(el, ['input', 'change'])
      ok = String(el.innerHTML || '') === saved.html
      unmark(el, saved.marked)
    } else {
      return JSON.stringify({ ok: false, reason: 'the field changed kind on the page' })
    }
    return JSON.stringify({ ok: ok, reason: ok ? undefined : 'the page did not take the earlier value back' })
  } catch (e) {
    return JSON.stringify({ ok: false, reason: String((e && (e as any).message) || e).slice(0, 120) })
  }
}
