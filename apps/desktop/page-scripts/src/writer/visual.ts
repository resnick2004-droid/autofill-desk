/**
 * What the student sees while a field is written: a highlight around the control (accent colour,
 * then green or red), scrolling it into view, and the typing plan (how many characters per step,
 * how fast). Settings arrive as `VisualArgs` from `visualArgs()` in browser/dom-writer.ts.
 */

/** The visual settings (DomVisualConfig, browser/types.ts) with the accent already turned into "r, g, b". */
export interface VisualArgs {
  speed: string
  showGlow: boolean
  scrollToField: boolean
  rgb: string
}

export interface GlowState {
  box: any
  active: boolean
  transition: string
  boxShadow: string
  borderRadius: string
  backgroundColor: string
}

export interface TypePlan {
  chars: string[]
  chunkSize: number
  stepMs: number
  leadMs: number
  tailMs: number
}

function getHighlightTarget(el: any): any {
  if (el.tagName === 'INPUT' && (el.type === 'radio' || el.type === 'checkbox')) {
    const lbl = el.closest && el.closest('label')
    if (lbl) return lbl
  }
  if (el.closest) {
    const mq = el.closest('.mq-editable-field')
    if (mq) return mq
  }
  return el
}

export function beginGlow(el: any, vis: VisualArgs): GlowState {
  const box = getHighlightTarget(el)
  const saved: GlowState = {
    box: box,
    active: vis.showGlow,
    transition: box.style.transition,
    boxShadow: box.style.boxShadow,
    borderRadius: box.style.borderRadius,
    backgroundColor: box.style.backgroundColor
  }
  if (vis.showGlow) {
    box.style.transition = 'box-shadow 180ms ease, background-color 180ms ease'
    if (!box.style.borderRadius) box.style.borderRadius = '6px'
    box.style.boxShadow = '0 0 0 3px rgba(' + vis.rgb + ', 0.58)'
    box.style.backgroundColor = 'rgba(' + vis.rgb + ', 0.09)'
  }
  if (vis.scrollToField) {
    try {
      box.scrollIntoView({ behavior: vis.speed === 'instant' ? 'auto' : 'smooth', block: 'center', inline: 'nearest' })
    } catch (e) {}
  }
  return saved
}

export function finishGlow(saved: GlowState, ok: boolean, vis: VisualArgs): void {
  if (!saved.active) return
  const box = saved.box
  box.style.boxShadow = ok ? '0 0 0 3px rgba(62, 207, 142, 0.65)' : '0 0 0 3px rgba(242, 85, 90, 0.65)'
  box.style.backgroundColor = ok ? 'rgba(62, 207, 142, 0.12)' : 'rgba(242, 85, 90, 0.10)'
  setTimeout(
    function () {
      box.style.boxShadow = saved.boxShadow
      box.style.backgroundColor = saved.backgroundColor
      setTimeout(function () {
        box.style.transition = saved.transition
        box.style.borderRadius = saved.borderRadius
      }, 200)
    },
    vis.speed === 'fast' ? 220 : 340
  )
}

export function computeTypePlan(text: unknown, vis: VisualArgs): TypePlan {
  const chars = Array.from(String(text || ''))
  const len = chars.length
  if (vis.speed === 'instant') return { chars: chars, chunkSize: Math.max(1, len), stepMs: 0, leadMs: 0, tailMs: 20 }
  if (vis.speed === 'fast') {
    if (len <= 16) return { chars: chars, chunkSize: 2, stepMs: 14, leadMs: 65, tailMs: 70 }
    return { chars: chars, chunkSize: Math.max(3, Math.ceil(len / 22)), stepMs: 12, leadMs: 65, tailMs: 70 }
  }
  if (len <= 14) return { chars: chars, chunkSize: 1, stepMs: 28, leadMs: 135, tailMs: 140 }
  if (len <= 45) return { chars: chars, chunkSize: 2, stepMs: 22, leadMs: 135, tailMs: 140 }
  const stepMs = 18
  const chunkSize = Math.max(2, Math.ceil(len / 48))
  return { chars: chars, chunkSize: chunkSize, stepMs: stepMs, leadMs: 135, tailMs: 140 }
}
