/**
 * The reading-order walk: text, math, pictures and controls in document order, through open
 * shadow roots and same-origin frames, into `ctx.out`. What it writes inside page chrome
 * (shared/chrome.ts) is also noted as a range, so the page's own text can be told from its menus.
 */
import { AF_QSCOPE_ATTR, AF_QSUBMIT_ATTR } from '../shared/attributes'
import { clean } from '../shared/text'
import { ATTR, BLOCK_TAGS, IGNORE_TAGS } from './constants'
import type { ExtractorContext, FieldRecord } from './context'
import { controlDescription, descAttr, imageDescription, imageName, imageTextMarker, svgChild } from './descriptions'
import { byIdInRoot, isHidden } from './dom'
import { startsPageChrome } from '../shared/chrome'
import { captureFigureElement } from './figures'
import { handleControl } from './controls'
import { handleAriaWidget } from './aria-widgets'
import { ariaDisabled, ariaReadonly, ariaWidgetRole, isNativeFormControl, roleOf } from '../shared/aria'
import { extractMathAwareText, getLabelText } from './labels'
import { noteAnswered } from './signals'

/** KaTeX / MathML with a TeX annotation, or MathJax with its assistive MathML: pushed as text. True when handled. */
function pushMath(ctx: ExtractorContext, el: Element, tag: string): boolean {
  // KaTeX / MathJax TeX extraction so equations aren't garbled
  if ((el.classList && el.classList.contains('katex')) || tag === 'MATH') {
    const tex = el.querySelector('annotation[encoding="application/x-tex"]')
    if (tex && clean(tex.textContent)) {
      ctx.out.push(' ' + clean(tex.textContent) + ' ')
      return true
    }
  }
  if (el.classList && (el.classList.contains('MathJax') || el.tagName === 'MJX-CONTAINER')) {
    const mml = el.querySelector('mjx-assistive-mml, math')
    if (mml) {
      const mt = clean(extractMathAwareText(ctx, mml))
      if (mt) {
        ctx.out.push(' ' + mt + ' ')
        return true
      }
    }
  }
  return false
}

/** An image or canvas: a figure marker, an image text marker, or its alt. */
function pushImage(ctx: ExtractorContext, el: Element): void {
  const figId = captureFigureElement(ctx, el)
  const alt = clean(el.getAttribute('alt') || el.getAttribute('title') || el.getAttribute('aria-label'))
  const imgDesc = imageDescription(ctx, el)
  if (figId) {
    ctx.out.push(' [[FIGURE id="' + figId + '"' + (alt ? ' alt="' + alt.replace(/"/g, "'").slice(0, 100) + '"' : '') + descAttr(imgDesc) + ']] ')
  } else if (imgDesc) {
    ctx.out.push(imageTextMarker(alt || imageName(el), imgDesc))
  } else if (alt) {
    ctx.out.push(' [IMG: ' + alt + '] ')
  }
}

/**
 * An inline svg or a role="img" picture: its accessible name and description at an image marker,
 * when it is described or figure-sized (small named icons stay as they were). True when the
 * picture's own parts are not to be walked.
 */
function pushPicture(ctx: ExtractorContext, el: Element, isRoleImg: boolean): boolean {
  const picDesc = imageDescription(ctx, el)
  const picName = imageName(el)
  const picRect = el.getBoundingClientRect ? el.getBoundingClientRect() : { width: 0, height: 0 }
  if (picDesc || (picName && picRect.width >= 55 && picRect.height >= 36)) {
    ctx.out.push(imageTextMarker(picName, picDesc))
    // A role="img" picture's own parts are presentational once it is named
    if (isRoleImg && (picName || picDesc)) return true
    // The svg's own title (and labels inside it) are now given at the marker
    const ownTitle = svgChild(el, 'title')
    if (ownTitle) ctx.consumedDesc.add(ownTitle)
    const picLb = clean(el.getAttribute('aria-labelledby')).split(' ')
    for (let pl = 0; pl < picLb.length; pl++) {
      const plRef = picLb[pl] ? byIdInRoot(el, picLb[pl]) : null
      if (plRef && el.contains(plRef)) ctx.consumedDesc.add(plRef)
    }
  }
  return false
}

/** MathQuill / custom math editor wrappers (common on WebAssign/Pearson/Cengage). True when handled. */
function pushMathEditor(ctx: ExtractorContext, el: Element): boolean {
  if (!(el.classList && el.classList.contains('mq-editable-field'))) return false
  const mqTa = el.querySelector('textarea')
  if (!mqTa || ctx.seenElements.has(mqTa)) return false
  ctx.seenElements.add(mqTa)
  ctx.totalControls++
  const mqRoot = el.querySelector('.mq-root-block')
  const mqVal = clean(mqRoot ? mqRoot.textContent : '')
  if (mqVal) {
    noteAnswered(ctx, mqTa, 'text', getLabelText(ctx, el), mqVal)
    ctx.out.push(' [ALREADY FILLED: "' + mqVal + '"] ')
  } else {
    const mqId = ctx.idPrefix + '_' + ++ctx.seq
    mqTa.setAttribute(ATTR, mqId)
    const mqLabel = getLabelText(ctx, el)
    const mqField: FieldRecord = { id: mqId, kind: 'text', label: (mqLabel || 'Math input').slice(0, 160) }
    const mqDescText = controlDescription(ctx, el, mqLabel) || controlDescription(ctx, mqTa, mqLabel)
    if (mqDescText) mqField.description = mqDescText
    ctx.fields.push(mqField)
    ctx.out.push(' [[INPUT id="' + mqId + '" type="math"' + descAttr(mqDescText) + ']] ')
  }
  return true
}

/** SUP / SUB with short text: written as ^(x) / _x glued to the text before. True when handled. */
function pushScript(ctx: ExtractorContext, el: Element, prefix: string, suffix: string): boolean {
  const txt = clean(el.textContent)
  if (txt && txt.length <= 24 && !el.querySelector('input, textarea, select')) {
    const out = ctx.out
    if (out.length > 0 && / $/.test(out[out.length - 1])) out[out.length - 1] = out[out.length - 1].replace(/ +$/, '')
    out.push(prefix + txt + suffix)
    return true
  }
  return false
}

export function walk(ctx: ExtractorContext, node: Node | null): void {
  if (!node) return
  if (node.nodeType === 1 && ctx.chromeFrom < 0 && startsPageChrome(node as Element)) {
    ctx.chromeFrom = ctx.out.length
    walkNode(ctx, node)
    ctx.chromeRanges.push([ctx.chromeFrom, ctx.out.length])
    ctx.chromeFrom = -1
    return
  }
  walkNode(ctx, node)
}

function walkNode(ctx: ExtractorContext, node: Node): void {
  if (node.nodeType === 3) {
    const t = clean(node.nodeValue)
    if (t) ctx.out.push(t + ' ')
    return
  }
  if (node.nodeType !== 1 && node.nodeType !== 9 && node.nodeType !== 11) return

  if (node.nodeType === 1) {
    const el = node as HTMLElement
    const tag = el.tagName
    if (IGNORE_TAGS[tag]) return
    // Already given at a marker as a description (a figure caption, a referenced hint)
    if (ctx.consumedDesc.has(el)) return
    if (isHidden(el)) return

    if (pushMath(ctx, el, tag)) return

    if (tag === 'IMG' || tag === 'CANVAS') {
      pushImage(ctx, el)
      return
    }

    const isSvgPic = String(tag).toLowerCase() === 'svg'
    const isRoleImg = (el.getAttribute('role') || '').toLowerCase() === 'img'
    if (isSvgPic || isRoleImg) {
      if (pushPicture(ctx, el, isRoleImg)) return
    }

    if (pushMathEditor(ctx, el)) return

    // ARIA widgets (radio, checkbox, listbox, combobox; switch is a setting): fields like native ones
    if (!el.isContentEditable) {
      const widgetRole = ariaWidgetRole(el)
      if (widgetRole && handleAriaWidget(ctx, el, widgetRole) === 'field') return
    }

    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable || (el.getAttribute('role') || '').toLowerCase() === 'textbox') {
      // A textbox widget marked read-only or disabled only shows a value (a styled picker's current
      // choice): it is text, read where it stands, not a control and not an answer already given
      const showsOnly = !isNativeFormControl(el) && roleOf(el) === 'textbox' && (ariaDisabled(el) || ariaReadonly(el))
      if (!showsOnly) {
        handleControl(ctx, el)
        return
      }
    }

    if (tag === 'TD' || tag === 'TH') {
      ctx.out.push(' | ')
    } else if (tag === 'SUP') {
      if (pushScript(ctx, el, '^(', ') ')) return
    } else if (tag === 'SUB') {
      if (pushScript(ctx, el, '_', ' ')) return
    } else if (BLOCK_TAGS[tag]) {
      ctx.out.push('\n')
    }

    // Same-origin iframe support
    if (tag === 'IFRAME') {
      try {
        const fd = (el as HTMLIFrameElement).contentDocument
        if (fd && fd.body) {
          ctx.out.push('\n')
          walk(ctx, fd.body)
          ctx.out.push('\n')
        }
      } catch (e) {}
      return
    }

    // Open Shadow DOM support
    if (el.shadowRoot) {
      walk(ctx, el.shadowRoot)
    }
  }

  const children = node.childNodes
  for (let i = 0; i < children.length; i++) {
    walk(ctx, children[i])
  }

  if (node.nodeType === 1 && BLOCK_TAGS[(node as Element).tagName]) {
    ctx.out.push('\n')
  }
}

// Clear old tags before re-scanning so IDs are fresh
export function clearTags(doc: Document): void {
  try {
    const prev = doc.querySelectorAll('[' + ATTR + ']')
    for (let i = 0; i < prev.length; i++) prev[i].removeAttribute(ATTR)
    const prevQ = doc.querySelectorAll('[' + AF_QSUBMIT_ATTR + ']')
    for (let q = 0; q < prevQ.length; q++) {
      prevQ[q].removeAttribute(AF_QSUBMIT_ATTR)
      prevQ[q].removeAttribute(AF_QSCOPE_ATTR)
    }
    const frames = doc.querySelectorAll('iframe')
    for (let j = 0; j < frames.length; j++) {
      try {
        const fd = frames[j].contentDocument
        if (fd) clearTags(fd)
      } catch (e) {}
    }
  } catch (e) {}
}
