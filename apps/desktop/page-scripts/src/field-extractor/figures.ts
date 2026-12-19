/**
 * Figures: images and canvases worth showing the vision model, captured once per element as a
 * JPEG (same-origin / data: images, canvases) or as an address the app fetches with the session
 * (cross-origin images). Tiny decorative icons and tool-launch button images are skipped.
 */
import { clean } from '../shared/text'
import { MAX_FIGURES } from './constants'
import type { ExtractorContext } from './context'
import { imageDescription } from './descriptions'

type ImageLike = HTMLImageElement & HTMLCanvasElement

/** The figure id of an image / canvas (null when not captured), computed once per element. */
export function captureFigureElement(ctx: ExtractorContext, el: Element): string | null {
  if (ctx.figIdByEl.has(el)) return ctx.figIdByEl.get(el) as string | null
  const capturedId = captureFigureElementOnce(ctx, el as ImageLike)
  ctx.figIdByEl.set(el, capturedId)
  if (capturedId) {
    const capDesc = imageDescription(ctx, el)
    if (capDesc) {
      for (let cf = ctx.figures.length - 1; cf >= 0; cf--) {
        if (ctx.figures[cf].id === capturedId) {
          ctx.figures[cf].description = capDesc
          break
        }
      }
    }
  }
  return capturedId
}

function altOf(el: Element): string {
  return clean((el.getAttribute && (el.getAttribute('alt') || el.getAttribute('aria-label') || el.getAttribute('title'))) || '')
}

/** A white-backed JPEG of the element drawn at the given size (base64, no data: prefix). */
function drawToJpeg(el: ImageLike, cw: number, ch: number): string {
  const c = el.ownerDocument.createElement('canvas')
  c.width = cw
  c.height = ch
  const g = c.getContext('2d') as CanvasRenderingContext2D
  g.fillStyle = '#ffffff'
  g.fillRect(0, 0, cw, ch)
  g.drawImage(el, 0, 0, cw, ch)
  return c.toDataURL('image/jpeg', 0.82).split(',')[1]
}

function captureFigureElementOnce(ctx: ExtractorContext, el: ImageLike): string | null {
  if (ctx.figures.length >= MAX_FIGURES) return null
  const tag = el.tagName
  const rect = el.getBoundingClientRect ? el.getBoundingClientRect() : { width: 0, height: 0 }
  const w = Math.round(rect.width || el.naturalWidth || el.width || 0)
  const h = Math.round(rect.height || el.naturalHeight || el.height || 0)
  const rawSrc = tag === 'IMG' ? el.currentSrc || el.src || '' : ''
  const rawAlt = altOf(el)
  // Ignore tiny decorative icons/spacers/bullets AND generic tool-launch button images (e.g. "Use SALT" button)
  const looksLikeMathImg = /math|eqn|eq_|formula|tex|latex|graph|plot|chart|fig|table|stat|dist|hist|curve/i.test(rawSrc + ' ' + rawAlt)
  const isUiIcon = /icon|logo|avatar|check|correct|incorrect|mark|spinner|arrow|chevron|close|help|info|flag|badge|button\s+hyperlink|use\s+salt/i.test(
    rawSrc + ' ' + rawAlt
  )
  if (isUiIcon && (w < 180 || /button\s+hyperlink|use\s+salt/i.test(rawAlt))) return null
  if (looksLikeMathImg ? w < 28 || h < 16 : w < 55 || h < 36) return null

  const figId = ctx.idPrefix + '_fig_' + ++ctx.figSeq
  const alt = altOf(el)
  const maxEdge = 768
  const scale = Math.min(1, maxEdge / Math.max(w, h))
  const cw = Math.max(1, Math.round(w * scale))
  const ch = Math.max(1, Math.round(h * scale))

  if (tag === 'CANVAS') {
    try {
      const b64 = drawToJpeg(el, cw, ch)
      if (b64) {
        ctx.figures.push({ id: figId, alt: alt, dataBase64: b64, mimeType: 'image/jpeg' })
        return figId
      }
    } catch (e) {}
    return null
  }

  if (tag === 'IMG') {
    const src = el.currentSrc || el.src || ''
    if (!src || /^data:image\/svg/i.test(src)) return null
    // Try direct canvas export first (works for same-origin and data: URLs)
    try {
      if (el.complete && el.naturalWidth > 0) {
        const ib64 = drawToJpeg(el, cw, ch)
        if (ib64) {
          ctx.figures.push({ id: figId, alt: alt, dataBase64: ib64, mimeType: 'image/jpeg' })
          return figId
        }
      }
    } catch (e) {
      // Cross-origin canvas taint — record srcUrl so Electron's authenticated session fetches it
    }
    if (/^https?:\/\//i.test(src)) {
      ctx.figures.push({ id: figId, alt: alt, srcUrl: src })
      return figId
    }
  }
  return null
}
