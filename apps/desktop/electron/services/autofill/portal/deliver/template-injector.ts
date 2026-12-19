/**
 * Custom Designer `.pptx` Slide Master Injector (`portal/deliver/template-injector.ts`).
 *
 * Powered by `pptx-automizer` (MIT, pure Node/TS). Accepts ANY real `.pptx` template buffer
 * (a university official deck, a Canva export, a SlidesCarnival / SlidesMania / Pitch template),
 * inspects its real slides and text elements, clones its master artwork/fonts/colors natively,
 * and injects a `DeliverableBlueprint` with zero "Lorem ipsum" leakage.
 */
import { existsSync, readFileSync } from 'fs'
import Automizer, { modify, NullLogger } from 'pptx-automizer'
import { parseInlineMarkup, runsPlainText } from '../../format/markup'
import type { DeliverableBlueprint, DeliverableSlideSpec } from './deliverable-engine'

function cleanText(raw: string): string {
  return runsPlainText(parseInlineMarkup(String(raw || '')), { links: true }).trim()
}

function formatSlideBodyForTemplate(s: DeliverableSlideSpec): string {
  const lines: string[] = []
  if (s.callout) lines.push(cleanText(s.callout))
  if (s.metrics && s.metrics.length > 0) {
    for (const m of s.metrics) {
      lines.push(`${cleanText(m.value)} — ${cleanText(m.label)}${m.detail ? ` (${cleanText(m.detail)})` : ''}`)
    }
  }
  if (s.steps && s.steps.length > 0) {
    for (const st of s.steps) {
      lines.push(`${cleanText(st.stepTitle)}: ${cleanText(st.detail || '')}`.replace(/:\s*$/, ''))
    }
  }
  if (s.leftHeading && s.bullets.length > 0) lines.push(cleanText(s.leftHeading))
  for (const b of s.bullets) lines.push(`• ${cleanText(b)}`)
  if (s.rightColumn && s.rightColumn.length > 0) {
    if (s.rightHeading) lines.push(cleanText(s.rightHeading))
    for (const r of s.rightColumn) lines.push(`• ${cleanText(r)}`)
  }
  if (s.tableRows && s.tableRows.length >= 2) {
    const hdr = s.tableRows[0].map(cleanText).join(' | ')
    lines.push(hdr)
    for (const row of s.tableRows.slice(1, 6)) {
      lines.push(row.map(cleanText).join(' | '))
    }
  }
  if (lines.length === 0) lines.push(cleanText(s.heading))
  return lines.join('\n')
}

export interface TemplateInjectionResult {
  buffer: Buffer
  slideCount: number
  templateSlidePool: number
}

/**
 * Injects `bp` into a student-supplied or designer `.pptx` template buffer while preserving the
 * template's original Slide Masters, backgrounds, vector artwork, typography, and colors.
 */
export async function injectBlueprintIntoPptxTemplate(
  templateSource: Buffer | string,
  bp: DeliverableBlueprint,
  courseName = ''
): Promise<TemplateInjectionResult | null> {
  const tplBuffer =
    typeof templateSource === 'string'
      ? existsSync(templateSource)
        ? readFileSync(templateSource)
        : null
      : templateSource
  if (!tplBuffer || tplBuffer.length < 1000) return null

  try {
    const automizer = new Automizer({
      removeExistingSlides: true,
      cleanup: true,
      verbosity: 0,
      logger: new NullLogger()
    })

    const pres = automizer.loadRoot(tplBuffer).load(tplBuffer, 'tpl')
    const info = await pres.getInfo()
    const slides = info.slidesByTemplate('tpl')
    if (!slides || slides.length === 0) return null

    const rankedTextEls = (slideIdx: number) => {
      const sl = slides[slideIdx]
      const els = (sl?.elements ?? []).filter((e) => e.hasTextBody && e.name)
      return [...els].sort((a, b) => (a.position?.y ?? 0) - (b.position?.y ?? 0))
    }

    // Slide 1 is treated as the cover template
    const coverTextEls = rankedTextEls(0)
    const contentCandidates: Array<{ slideNum: number; textNames: string[] }> = []
    for (let i = 1; i < slides.length; i++) {
      const names = rankedTextEls(i).map((e) => e.name)
      if (names.length >= 2) {
        contentCandidates.push({ slideNum: slides[i].number, textNames: names })
      }
    }
    // Fallback if template only has 1 slide or single-textbox slides
    if (contentCandidates.length === 0) {
      const fallbackIdx = slides.length > 1 ? 1 : 0
      const names = rankedTextEls(fallbackIdx).map((e) => e.name)
      if (names.length === 0) return null
      contentCandidates.push({ slideNum: slides[fallbackIdx].number, textNames: names })
    }

    // 1. Cover Slide
    pres.addSlide('tpl', slides[0].number, (slide) => {
      if (coverTextEls[0]) {
        slide.modifyElement(coverTextEls[0].name, [modify.setText(cleanText(bp.title))])
      }
      if (coverTextEls[1]) {
        const sub = cleanText(bp.subtitle || courseName)
        slide.modifyElement(coverTextEls[1].name, [modify.setText(sub)])
      }
      for (const extra of coverTextEls.slice(2)) {
        slide.modifyElement(extra.name, [modify.setText('')])
      }
    })

    // 2. Content Slides — cycle cleanly across all available content master layouts in the template
    bp.slides.forEach((s, idx) => {
      const cand = contentCandidates[idx % contentCandidates.length]
      const headingName = cand.textNames[0]
      const bodyName = cand.textNames[1] || cand.textNames[0]
      const bodyText = formatSlideBodyForTemplate(s)

      pres.addSlide('tpl', cand.slideNum, (slide) => {
        if (headingName === bodyName) {
          slide.modifyElement(headingName, [modify.setText(`${cleanText(s.heading)}\n\n${bodyText}`)])
        } else {
          slide.modifyElement(headingName, [modify.setText(cleanText(s.heading))])
          slide.modifyElement(bodyName, [modify.setText(bodyText)])
        }
        // Clear any remaining placeholder text boxes so zero template dummy text survives
        for (const extra of cand.textNames.slice(2)) {
          slide.modifyElement(extra, [modify.setText('')])
        }
      })
    })

    // 3. References Slide
    const hasRefs = bp.citations.length > 0
    if (hasRefs) {
      const cand = contentCandidates[contentCandidates.length - 1]
      const refsBody = bp.citations.map((c, i) => `${i + 1}. ${cleanText(c)}`).join('\n')
      pres.addSlide('tpl', cand.slideNum, (slide) => {
        if (cand.textNames.length >= 2) {
          slide.modifyElement(cand.textNames[0], [modify.setText('References')])
          slide.modifyElement(cand.textNames[1], [modify.setText(refsBody)])
          for (const extra of cand.textNames.slice(2)) {
            slide.modifyElement(extra, [modify.setText('')])
          }
        } else {
          slide.modifyElement(cand.textNames[0], [modify.setText(`References\n\n${refsBody}`)])
        }
      })
    }

    const zip = await pres.getJSZip()
    const buffer = await zip.generateAsync({ type: 'nodebuffer' })
    return {
      buffer,
      slideCount: 1 + bp.slides.length + (hasRefs ? 1 : 0),
      templateSlidePool: contentCandidates.length
    }
  } catch {
    return null
  }
}
