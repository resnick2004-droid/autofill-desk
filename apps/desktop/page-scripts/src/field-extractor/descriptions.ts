/**
 * Accessible names and descriptions (structure first, no keyword rules).
 *
 * A control's description is the text of the elements its `aria-describedby` / `aria-details` name
 * (ids resolved in the control's own root, read even when the referenced element is hidden, as the
 * accessibility standard does), plus its `title` when that differs from its label. An image's
 * description is the same references, the references of the one-image `figure` that holds it, and
 * that figure's rendered `figcaption`. Both are bounded by the description maximum.
 */
import { clean } from '../shared/text'
import { BLOCK_TAGS, EMBED_SELECTOR, IGNORE_TAGS } from './constants'
import type { ExtractorContext } from './context'
import { attrSafe, byIdInRoot, clip, isControlEl, isHidden, sameText } from './dom'

/** A description part: plain text, or the text of an element given whole (then not repeated where it sits). */
export type DescriptionPart = string | { text: string; el: Element }

// Text of a referenced element, hidden parts included (the standard reads referenced content
// whether or not it is shown). Never the text of a control; an embedded image gives its alt.
export function refText(node: Node | null, depth: number): string {
  if (!node || depth > 60) return ''
  if (node.nodeType === 3) return node.nodeValue || ''
  if (node.nodeType !== 1 && node.nodeType !== 11) return ''
  let buf = ''
  if (node.nodeType === 1) {
    const el = node as Element
    const tag = el.tagName
    if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT' || tag === 'TEMPLATE') return ''
    if (isControlEl(el)) return ''
    if (tag === 'IMG') return ' ' + (el.getAttribute('alt') || '') + ' '
    if (tag === 'BR') return ' '
    const tex = el.querySelector && el.querySelector('annotation[encoding="application/x-tex"]')
    if (tex && ((el.classList && el.classList.contains('katex')) || tag === 'MATH')) return ' ' + clean(tex.textContent) + ' '
    if (el.shadowRoot) buf += refText(el.shadowRoot, depth + 1)
  }
  for (let i = 0; i < node.childNodes.length; i++) buf += refText(node.childNodes[i], depth + 1)
  return node.nodeType === 1 && BLOCK_TAGS[(node as Element).tagName] ? ' ' + buf + ' ' : buf
}

// Rendered text only (hidden parts skipped): for captions nothing references
export function renderedText(node: Node | null, depth: number): string {
  if (!node || depth > 60) return ''
  if (node.nodeType === 3) return node.nodeValue || ''
  if (node.nodeType !== 1 && node.nodeType !== 11) return ''
  if (node.nodeType === 1) {
    const el = node as Element
    const tag = el.tagName
    if (IGNORE_TAGS[tag] || tag === 'TEMPLATE' || isHidden(el) || isControlEl(el)) return ''
    if (tag === 'IMG') return ' ' + (el.getAttribute('alt') || '') + ' '
  }
  let buf = ''
  if (node.nodeType === 1 && (node as Element).shadowRoot) buf += renderedText((node as Element).shadowRoot, depth + 1)
  for (let i = 0; i < node.childNodes.length; i++) buf += renderedText(node.childNodes[i], depth + 1)
  return node.nodeType === 1 && BLOCK_TAGS[(node as Element).tagName] ? ' ' + buf + ' ' : buf
}

// Placed at a marker: not repeated where it sits, unless it holds controls or embedded content
function consumeDesc(ctx: ExtractorContext, el: Element): void {
  try {
    if (el && el.nodeType === 1 && !(el.querySelector && el.querySelector(EMBED_SELECTOR))) ctx.consumedDesc.add(el)
  } catch (e) {}
}

// Elements named by aria-describedby and aria-details (several ids each), in order
export function describedByElements(el: Element): Element[] {
  const out: Element[] = []
  const attrs = ['aria-describedby', 'aria-details']
  for (let a = 0; a < attrs.length; a++) {
    const v = el.getAttribute && el.getAttribute(attrs[a])
    if (!v) continue
    const ids = clean(v).split(' ')
    for (let i = 0; i < ids.length; i++) {
      const ref = byIdInRoot(el, ids[i])
      if (!ref || ref === el || isControlEl(ref) || out.indexOf(ref) !== -1) continue
      out.push(ref)
    }
  }
  return out
}

// Parts are strings or { text, el }. An element whose text is given whole in the description is
// not repeated where it sits; one dropped (it only repeats the label) stays where it is.
export function joinDescription(ctx: ExtractorContext, parts: DescriptionPart[], label: string): string {
  const kept: string[] = []
  const keptEls: Element[] = []
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]
    const p = clean(typeof part === 'string' ? part : part && part.text)
    if (!p || (label && sameText(p, label))) continue
    let dup = false
    for (let k = 0; k < kept.length; k++) {
      if (sameText(kept[k], p)) {
        dup = true
        break
      }
    }
    if (!dup) kept.push(p)
    if (part && typeof part !== 'string' && part.el) keptEls.push(part.el)
  }
  const joined = kept.join(' ')
  if (joined.length <= ctx.descriptionMax) for (let e = 0; e < keptEls.length; e++) consumeDesc(ctx, keptEls[e])
  return clip(joined, ctx.descriptionMax)
}

// Accessible description of a control: referenced text (hidden or not) + a title that is not its label
export function controlDescription(ctx: ExtractorContext, el: Element | null, label: string): string {
  if (!el || el.nodeType !== 1) return ''
  const parts: DescriptionPart[] = []
  const refs = describedByElements(el)
  for (let i = 0; i < refs.length; i++) parts.push({ text: refText(refs[i], 0), el: refs[i] })
  const title = el.getAttribute('title')
  if (title && !(label && sameText(title, label))) parts.push(title)
  return joinDescription(ctx, parts, label)
}

// Accessible name of an image-like element (img alt, role="img" / svg labels, an svg's own title)
export function imageName(el: Element | null): string {
  if (!el || el.nodeType !== 1) return ''
  const al = clean(el.getAttribute('aria-label'))
  if (al) return al
  const lb = el.getAttribute('aria-labelledby')
  if (lb) {
    const ids = clean(lb).split(' ')
    const parts: string[] = []
    for (let i = 0; i < ids.length; i++) {
      const ref = byIdInRoot(el, ids[i])
      if (ref && ref !== el) parts.push(refText(ref, 0))
    }
    const t = clean(parts.join(' '))
    if (t) return t
  }
  if (el.tagName === 'IMG') return clean(el.getAttribute('alt') || el.getAttribute('title'))
  const svgTitle = svgChild(el, 'title')
  if (svgTitle) return clean(svgTitle.textContent)
  return clean(el.getAttribute('title'))
}

// An svg's own <title> / <desc> child
export function svgChild(el: Element, name: string): Element | null {
  if (String(el.tagName).toLowerCase() !== 'svg') return null
  for (let c = 0; c < el.children.length; c++) {
    if (String(el.children[c].tagName).toLowerCase() === name) return el.children[c]
  }
  return null
}

function isImageLike(n: Element | null): boolean {
  if (!n || n.nodeType !== 1) return false
  const t = String(n.tagName).toLowerCase()
  return t === 'img' || t === 'canvas' || t === 'svg' || (n.getAttribute('role') || '').toLowerCase() === 'img'
}

// Accessible description of an image: referenced text (hidden or not), an svg's own desc, and
// the rendered caption of the figure it alone illustrates
export function imageDescription(ctx: ExtractorContext, el: Element | null): string {
  if (!el || el.nodeType !== 1) return ''
  if (ctx.descByEl.has(el)) return ctx.descByEl.get(el) as string
  const name = imageName(el)
  const parts: DescriptionPart[] = []
  const refs = describedByElements(el)
  for (let i = 0; i < refs.length; i++) parts.push({ text: refText(refs[i], 0), el: refs[i] })
  const svgDesc = svgChild(el, 'desc')
  if (svgDesc) parts.push({ text: svgDesc.textContent as string, el: svgDesc })
  try {
    const fig = el.closest ? el.closest('figure') : null
    if (fig) {
      const imgs = fig.querySelectorAll('img, canvas, svg, [role="img"]')
      let own = 0
      for (let m = 0; m < imgs.length; m++) {
        // an svg inside a role="img" (or another svg) is part of that one picture
        let par = imgs[m].parentElement
        let nested = false
        while (par && par !== fig) {
          if (isImageLike(par)) {
            nested = true
            break
          }
          par = par.parentElement
        }
        if (!nested) own++
      }
      // The description the figure itself names (aria-describedby / aria-details on the figure)
      // is its one picture's description
      if (own === 1) {
        const figRefs = describedByElements(fig)
        for (let fr = 0; fr < figRefs.length; fr++) {
          if (refs.indexOf(figRefs[fr]) !== -1 || figRefs[fr].contains(el)) continue
          refs.push(figRefs[fr])
          parts.push({ text: refText(figRefs[fr], 0), el: figRefs[fr] })
        }
      }
      let cap: Element | null = null
      for (let k = 0; k < fig.children.length; k++) {
        if (fig.children[k].tagName === 'FIGCAPTION') {
          cap = fig.children[k]
          break
        }
      }
      let capReferenced = false
      for (let r = 0; cap && r < refs.length; r++) {
        if (refs[r] === cap || refs[r].contains(cap) || cap.contains(refs[r])) capReferenced = true
      }
      if (cap && own === 1 && !capReferenced && !isHidden(cap)) parts.push({ text: renderedText(cap, 0), el: cap })
    }
  } catch (e) {}
  if (el.tagName !== 'IMG' && el.tagName !== 'CANVAS') {
    const t = el.getAttribute('title')
    if (t && !sameText(t, name)) parts.push(t)
  }
  const d = joinDescription(ctx, parts, name)
  ctx.descByEl.set(el, d)
  return d
}

// Text marker for an image that is not captured as a figure
export function imageTextMarker(name: string, desc: string): string {
  if (!name && !desc) return ''
  return ' [IMG: ' + (name || '') + (desc ? (name ? ' | ' : '') + 'description: ' + desc : '') + '] '
}

// A label that carries an image description may run longer than a plain text label
export function labelCap(ctx: ExtractorContext, label: unknown, plainMax: number): string {
  const s = String(label || '')
  const max = s.indexOf('description="') !== -1 || s.indexOf('description: ') !== -1 ? ctx.descriptionMax + 240 : plainMax
  return s.slice(0, max)
}

export function withoutDescriptions(s: unknown): string {
  return String(s || '')
    .replace(/ description="[^"]*"/g, '')
    .replace(/ ?\|? ?description: [^\]]*\]/g, ']')
}

export function descAttr(desc: string): string {
  return desc ? ' description="' + attrSafe(desc) + '"' : ''
}
