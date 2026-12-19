/**
 * One field at a time, animated, in three scripts:
 *  - `fillOneAnimated` (async): highlights, types and verifies inside one call; resolves to the
 *    DomSingleFillResult JSON. For the app's own browser, where `executeJavaScript` awaits a promise.
 *  - `startOneAnimated` (synchronous): schedules the same highlight and typing with timers and returns
 *    at once `{ok, durationMs}`, for AppleScript `execute javascript`, which does not await a promise;
 *    the caller waits `durationMs`, then runs
 *  - `verifyOne`: reads the control back (DomSingleFillResult JSON).
 */
import { findById, fireEvents, fireMouse, isTextBox, matchOption, norm, resolveTargetId, setNativeValue, writeChoiceControl, writeTextControl, type WriterItem } from './dom'
import { ariaWriteRole, isKeyOnlyTextbox, readAria, textboxHolds, typeIntoKeyOnlyTextbox, writeAriaChoice, writeAriaSelect } from './aria'
import { writeRichText } from './rich-text'
import { beginGlow, computeTypePlan, finishGlow, type VisualArgs } from './visual'

/** Arguments of the animated scripts, passed by browser/dom-writer.ts as a JSON literal. */
export interface SingleFieldArgs {
  item: WriterItem
  vis: VisualArgs
}

/** Arguments of the verify script. */
export interface VerifyArgs {
  item: WriterItem
}

function wait(ms: number): Promise<void> {
  return ms > 0
    ? new Promise(function (r) {
        setTimeout(r, ms)
      })
    : Promise.resolve()
}

export async function fillOneAnimated(args: SingleFieldArgs): Promise<string> {
  const item = args.item
  const VIS = args.vis
  const el = findById(document, resolveTargetId(item))
  if (!el) return JSON.stringify({ ok: false, id: item.id, value: '', reason: 'Element not found in DOM' })

  const leadMs = VIS.speed === 'instant' ? 0 : VIS.speed === 'fast' ? 65 : 140
  const tailMs = VIS.speed === 'instant' ? 20 : VIS.speed === 'fast' ? 75 : 160
  const saved = beginGlow(el, VIS)
  await wait(leadMs)

  try {
    const tag = el.tagName

    if (tag === 'SELECT') {
      const m = matchOption(el, item.value)
      const opts = m.opts
      const match = m.match
      if (!match) {
        finishGlow(saved, false, VIS)
        return JSON.stringify({ ok: false, id: item.id, value: '', reason: 'Option not found in dropdown' })
      }
      el.focus && el.focus()
      fireMouse(el, 'mousedown')
      setNativeValue(el, match.value)
      el.selectedIndex = opts.indexOf(match)
      fireEvents(el, ['input', 'change', 'focusout', 'blur'])
      if (el.form) {
        try {
          fireEvents(el.form, ['change'])
        } catch (e) {}
      }
      const selOk = el.value === match.value
      finishGlow(saved, selOk, VIS)
      await wait(tailMs)
      return JSON.stringify({
        ok: selOk,
        id: item.id,
        value: selOk ? (match.textContent || match.value).trim() : '',
        reason: selOk ? undefined : 'Dropdown value did not persist'
      })
    }

    if (tag === 'INPUT' && (el.type === 'radio' || el.type === 'checkbox')) {
      writeChoiceControl(el)
      const chkOk = Boolean(el.checked)
      finishGlow(saved, chkOk, VIS)
      await wait(tailMs)
      return JSON.stringify({
        ok: chkOk,
        id: item.id,
        value: chkOk ? item.value || 'checked' : '',
        reason: chkOk ? undefined : 'Radio/checkbox did not stay checked'
      })
    }

    if (tag === 'INPUT' || tag === 'TEXTAREA') {
      el.focus && el.focus()
      const plan = computeTypePlan(item.value, VIS)
      if (plan.stepMs > 0) {
        let built = ''
        for (let i = 0; i < plan.chars.length; i += plan.chunkSize) {
          built += plan.chars.slice(i, i + plan.chunkSize).join('')
          writeTextControl(el, built, false)
          await wait(plan.stepMs)
        }
      }
      writeTextControl(el, item.value, true)
      const inpOk = norm(el.value) === norm(item.value) || String(el.value).length > 0
      finishGlow(saved, inpOk, VIS)
      await wait(plan.tailMs)
      return JSON.stringify({
        ok: inpOk,
        id: item.id,
        value: String(el.value || ''),
        reason: inpOk ? undefined : 'Input value did not persist'
      })
    }

    // ARIA widgets (writer/aria.ts)
    const widgetRole = ariaWriteRole(el)
    if (widgetRole) {
      const isList = widgetRole === 'listbox' || widgetRole === 'combobox'
      const res = isList ? writeAriaSelect(el, item.value) : writeAriaChoice(el)
      finishGlow(saved, res.ok, VIS)
      await wait(tailMs)
      return JSON.stringify({
        ok: res.ok,
        id: item.id,
        value: res.ok ? (isList ? res.value : item.value || 'checked') : '',
        reason: res.ok ? undefined : res.reason
      })
    }

    if (isKeyOnlyTextbox(el)) {
      const typed = item.plain || item.value
      let tRes = typeIntoKeyOnlyTextbox(el, typed)
      if (!tRes.ok) {
        writeRichText(el, item.value, item.rich)
        fireEvents(el, ['input', 'change', 'blur'])
        tRes = textboxHolds(el, typed)
      }
      finishGlow(saved, tRes.ok, VIS)
      await wait(tailMs)
      return JSON.stringify({ ok: tRes.ok, id: item.id, value: tRes.ok ? String(el.textContent || '') : '', reason: tRes.ok ? undefined : tRes.reason })
    }

    if (isTextBox(el)) {
      el.focus && el.focus()
      const cePlan = computeTypePlan(item.plain || item.value, VIS)
      if (cePlan.stepMs > 0) {
        let ceBuilt = ''
        for (let j = 0; j < cePlan.chars.length; j += cePlan.chunkSize) {
          ceBuilt += cePlan.chars.slice(j, j + cePlan.chunkSize).join('')
          el.textContent = ceBuilt
          fireEvents(el, ['input'])
          await wait(cePlan.stepMs)
        }
      }
      writeRichText(el, item.value, item.rich)
      fireEvents(el, ['input', 'change', 'blur'])
      const ceOk = norm(el.textContent).length > 0
      finishGlow(saved, ceOk, VIS)
      await wait(cePlan.tailMs)
      return JSON.stringify({
        ok: ceOk,
        id: item.id,
        value: String(el.textContent || ''),
        reason: ceOk ? undefined : 'Rich text box remained empty'
      })
    }

    finishGlow(saved, false, VIS)
    return JSON.stringify({ ok: false, id: item.id, value: '', reason: 'Unsupported element type: ' + tag })
  } catch (e: any) {
    finishGlow(saved, false, VIS)
    return JSON.stringify({ ok: false, id: item.id, value: '', reason: String((e && e.message) || e) })
  }
}

export function startOneAnimated(args: SingleFieldArgs): string {
  const item = args.item
  const VIS = args.vis
  const el = findById(document, resolveTargetId(item))
  if (!el) return JSON.stringify({ ok: false, reason: 'Element not found in DOM' })

  const saved = beginGlow(el, VIS)
  const tag = el.tagName
  const leadMs = VIS.speed === 'instant' ? 0 : VIS.speed === 'fast' ? 60 : 120
  const quickTotal = VIS.speed === 'instant' ? 60 : VIS.speed === 'fast' ? 150 : 280

  if (tag === 'SELECT') {
    const applySel = function (): void {
      const m = matchOption(el, item.value)
      const opts = m.opts
      const match = m.match
      if (match) {
        el.focus && el.focus()
        fireMouse(el, 'mousedown')
        setNativeValue(el, match.value)
        el.selectedIndex = opts.indexOf(match)
        fireEvents(el, ['input', 'change', 'focusout', 'blur'])
        if (el.form) {
          try {
            fireEvents(el.form, ['change'])
          } catch (e) {}
        }
        finishGlow(saved, el.value === match.value, VIS)
      } else {
        finishGlow(saved, false, VIS)
      }
    }
    if (leadMs === 0) applySel()
    else setTimeout(applySel, leadMs)
    return JSON.stringify({ ok: true, durationMs: quickTotal })
  }

  if (tag === 'INPUT' && (el.type === 'radio' || el.type === 'checkbox')) {
    const applyChk = function (): void {
      writeChoiceControl(el)
      finishGlow(saved, Boolean(el.checked), VIS)
    }
    if (leadMs === 0) applyChk()
    else setTimeout(applyChk, leadMs)
    return JSON.stringify({ ok: true, durationMs: quickTotal })
  }

  const widgetRole = ariaWriteRole(el)
  if (widgetRole || isKeyOnlyTextbox(el)) {
    const applyWidget = function (): void {
      let ok = false
      if (widgetRole) {
        ok = (widgetRole === 'listbox' || widgetRole === 'combobox' ? writeAriaSelect(el, item.value) : writeAriaChoice(el)).ok
      } else {
        const typed = item.plain || item.value
        ok = typeIntoKeyOnlyTextbox(el, typed).ok
        if (!ok) {
          writeRichText(el, item.value, item.rich)
          fireEvents(el, ['input', 'change', 'blur'])
          ok = textboxHolds(el, typed).ok
        }
      }
      finishGlow(saved, ok, VIS)
    }
    if (leadMs === 0) applyWidget()
    else setTimeout(applyWidget, leadMs)
    return JSON.stringify({ ok: true, durationMs: quickTotal })
  }

  if (tag === 'INPUT' || tag === 'TEXTAREA' || isTextBox(el)) {
    const isCE = tag !== 'INPUT' && tag !== 'TEXTAREA'
    const plan = computeTypePlan(isCE && item.plain ? item.plain : item.value, VIS)
    if (plan.stepMs === 0) {
      el.focus && el.focus()
      if (isCE) {
        writeRichText(el, item.value, item.rich)
        fireEvents(el, ['keydown', 'input', 'keyup', 'change', 'focusout', 'blur'])
      } else {
        writeTextControl(el, item.value, true)
      }
      const okInst = isCE ? norm(el.textContent).length > 0 : norm(el.value) === norm(item.value) || String(el.value).length > 0
      finishGlow(saved, okInst, VIS)
      return JSON.stringify({ ok: true, durationMs: 60 })
    }

    let idx = 0
    let built = ''
    const totalSteps = Math.max(1, Math.ceil(plan.chars.length / plan.chunkSize))
    const totalMs = plan.leadMs + totalSteps * plan.stepMs + plan.tailMs

    setTimeout(function () {
      el.focus && el.focus()
      const timer = setInterval(function () {
        built += plan.chars.slice(idx, idx + plan.chunkSize).join('')
        idx += plan.chunkSize
        if (isCE) {
          el.textContent = built
          fireEvents(el, ['input'])
        } else {
          writeTextControl(el, built, false)
        }

        if (idx >= plan.chars.length) {
          clearInterval(timer)
          if (isCE) {
            writeRichText(el, item.value, item.rich)
            fireEvents(el, ['keydown', 'input', 'keyup', 'change', 'focusout', 'blur'])
          } else {
            writeTextControl(el, item.value, true)
          }
          const ok = isCE ? norm(el.textContent).length > 0 : norm(el.value) === norm(item.value) || String(el.value).length > 0
          finishGlow(saved, ok, VIS)
        }
      }, plan.stepMs)
    }, plan.leadMs)

    return JSON.stringify({ ok: true, durationMs: totalMs })
  }

  finishGlow(saved, false, VIS)
  return JSON.stringify({ ok: false, reason: 'Unsupported element type: ' + tag })
}

export function verifyOne(args: VerifyArgs): string {
  const item = args.item
  const el = findById(document, resolveTargetId(item))
  if (!el) return JSON.stringify({ ok: false, id: item.id, value: '', reason: 'Element not found' })
  const tag = el.tagName
  if (tag === 'SELECT') {
    const sel = el.options && el.selectedIndex >= 0 ? el.options[el.selectedIndex] : null
    const ok = Boolean(sel && sel.value)
    return JSON.stringify({ ok: ok, id: item.id, value: ok ? (sel.textContent || sel.value).trim() : '', reason: ok ? undefined : 'Dropdown not selected' })
  }
  if (tag === 'INPUT' && (el.type === 'radio' || el.type === 'checkbox')) {
    const cOk = Boolean(el.checked)
    return JSON.stringify({ ok: cOk, id: item.id, value: cOk ? item.value || 'checked' : '', reason: cOk ? undefined : 'Did not stay checked' })
  }
  if (ariaWriteRole(el)) {
    const read = readAria(el)
    const choice = ariaWriteRole(el) !== 'listbox' && ariaWriteRole(el) !== 'combobox'
    return JSON.stringify({ ok: read.ok, id: item.id, value: read.ok ? (choice ? item.value || 'checked' : read.value) : '', reason: read.ok ? undefined : read.reason })
  }
  if (tag === 'INPUT' || tag === 'TEXTAREA') {
    const iOk = String(el.value || '').trim().length > 0
    return JSON.stringify({ ok: iOk, id: item.id, value: String(el.value || ''), reason: iOk ? undefined : 'Input remained empty' })
  }
  const txt = String(el.textContent || '').trim()
  return JSON.stringify({ ok: txt.length > 0, id: item.id, value: txt, reason: txt.length > 0 ? undefined : 'Box remained empty' })
}
