import { parseInlineMarkup, parseMarkup } from '../../format/markup'
import { docxBlocksXml, docxLinkRelsXml, docxNumberingXml, docxRunsXml, newDocxContext, type DocxBodyStyle } from '../../format/markup-office'
import { createZipBuffer } from '../../format/zip-write'
import { docxLayoutFor, isNothingStated, type DocxLayout, type StatedFormat } from './stated-format'
import { countWords } from '../../voice-engine'
import { visibleText, xmlEsc } from './deliverable-pptx-shapes'
import { DeliverableBlueprint, DeliverableSectionSpec } from './deliverable-types'

// ---------------------------------------------------------------------------
// Publication-Grade OOXML Word Document (.docx) Builder
// Academic Typography: 1-in margins, Georgia/Calibri, 1.35x line spacing,
// Navy Bottom-Bordered Title Header, Bold Heading 1, Hanging-Indent References
// ---------------------------------------------------------------------------
/**
 * What the Word builder writes for each kind of paragraph: today's typography, or a stated format's
 * layout field by field (portal/deliver/stated-format.ts `docxLayoutFor`). With nothing stated every
 * string below is exactly today's, so the file is too.
 */
export interface DocxTheme {
  layout: DocxLayout
  /** Type face of a run whose face today is `todays`. */
  face: (todays: string) => string
  /** Size (half-points) of a run whose size today is `todays`. */
  size: (todays: number) => number
  /** `<w:spacing …/>` of a paragraph whose spacing today is before/after/line (`before` null = not written). */
  spacing: (before: number | null, after: number, line: number) => string
  fonts: (todays: string) => string
}

export function docxTheme(bp: Pick<DeliverableBlueprint, 'statedFormat' | 'kind'>): DocxTheme {
  // The layout of a stated format applies to the work the student hands in, not to a recording's
  // talking points or a study guide
  const applies = bp.kind === 'paper' || bp.kind === 'mixed' || bp.kind === 'project'
  const layout = applies ? docxLayoutFor(bp.statedFormat) : docxLayoutFor(null)
  const face = (todays: string): string => layout.font ?? todays
  return {
    layout,
    face,
    size: (todays) => layout.sz ?? todays,
    spacing: (before, after, line) =>
      layout.line !== null
        ? `<w:spacing w:before="0" w:after="0" w:line="${layout.line}" w:lineRule="auto"/>`
        : before === null
          ? `<w:spacing w:after="${after}" w:line="${line}" w:lineRule="auto"/>`
          : `<w:spacing w:before="${before}" w:after="${after}" w:line="${line}" w:lineRule="auto"/>`,
    fonts: (todays) => {
      const f = face(todays)
      return `<w:rFonts w:ascii="${f}" w:hAnsi="${f}" w:cs="${f}"/>`
    }
  }
}

export function buildDocxStylesXml(t: DocxTheme = docxTheme({ kind: 'paper' })): string {
  const sz = (todays: number): string => `<w:sz w:val="${t.size(todays)}"/><w:szCs w:val="${t.size(todays)}"/>`
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
    `<w:docDefaults>` +
    `<w:rPrDefault><w:rPr>` +
    t.fonts('Georgia') +
    `<w:color w:val="1E293B"/>` +
    sz(22) +
    `</w:rPr></w:rPrDefault>` +
    `<w:pPrDefault><w:pPr>${t.spacing(null, 160, 320)}</w:pPr></w:pPrDefault>` +
    `</w:docDefaults>` +
    `<w:style w:type="paragraph" w:default="1" w:styleId="Normal">` +
    `<w:name w:val="Normal"/>` +
    `<w:pPr>${t.spacing(null, 160, 320)}</w:pPr>` +
    `<w:rPr>${t.fonts('Georgia')}<w:color w:val="1E293B"/>${sz(22)}</w:rPr>` +
    `</w:style>` +
    `<w:style w:type="paragraph" w:styleId="Title">` +
    `<w:name w:val="Title"/>` +
    `<w:pPr>${t.spacing(0, 80, 264)}</w:pPr>` +
    `<w:rPr>${t.fonts('Calibri')}<w:b/><w:color w:val="0F172A"/>${sz(40)}</w:rPr>` +
    `</w:style>` +
    `<w:style w:type="paragraph" w:styleId="Subtitle">` +
    `<w:name w:val="Subtitle"/>` +
    `<w:pPr>${t.spacing(0, 240, 276)}<w:pBdr><w:bottom w:val="single" w:sz="18" w:space="8" w:color="1E293B"/></w:pBdr></w:pPr>` +
    `<w:rPr>${t.fonts('Calibri')}<w:i/><w:color w:val="475569"/>${sz(24)}</w:rPr>` +
    `</w:style>` +
    `<w:style w:type="paragraph" w:styleId="Heading1">` +
    `<w:name w:val="heading 1"/>` +
    `<w:basedOn w:val="Normal"/>` +
    `<w:next w:val="Normal"/>` +
    `<w:pPr><w:keepNext/>${t.spacing(320, 120, 276)}<w:pBdr><w:bottom w:val="single" w:sz="4" w:space="4" w:color="CBD5E1"/></w:pBdr></w:pPr>` +
    `<w:rPr>${t.fonts('Calibri')}<w:b/><w:color w:val="0F172A"/>${sz(28)}</w:rPr>` +
    `</w:style>` +
    `<w:style w:type="paragraph" w:styleId="Heading2">` +
    `<w:name w:val="heading 2"/>` +
    `<w:basedOn w:val="Normal"/>` +
    `<w:next w:val="Normal"/>` +
    `<w:pPr><w:keepNext/>${t.spacing(200, 100, 276)}</w:pPr>` +
    `<w:rPr>${t.fonts('Calibri')}<w:b/><w:color w:val="0F172A"/>${sz(24)}</w:rPr>` +
    `</w:style>` +
    `<w:style w:type="paragraph" w:styleId="Reference">` +
    `<w:name w:val="Reference"/>` +
    `<w:basedOn w:val="Normal"/>` +
    `<w:pPr>${t.spacing(0, 120, 300)}<w:ind w:left="720" w:hanging="720"/></w:pPr>` +
    `<w:rPr>${t.fonts('Georgia')}<w:color w:val="1E293B"/>${sz(21)}</w:rPr>` +
    `</w:style>` +
    `</w:styles>`
  )
}

/** First-line indent of a prose paragraph when a line spacing is stated (academic convention: ½ in). */
export const STATED_FIRST_LINE_INDENT = 720

/** The blueprint carrying a stated format; unchanged (no field added) when nothing is stated. */
export function withStatedFormat(bp: DeliverableBlueprint, f: StatedFormat | null | undefined): DeliverableBlueprint {
  return f && !isNothingStated(f) ? { ...bp, statedFormat: f } : bp
}

export function buildDocxBuffer(bp: DeliverableBlueprint): Buffer {
  const dateLabel = new Date().toLocaleDateString('en-US', {
    month: 'long',
    day: 'numeric',
    year: 'numeric'
  })
  const subtitleLine = [bp.subtitle?.trim(), dateLabel].filter(Boolean).join('  ·  ')
  const ctx = newDocxContext()
  const t = docxTheme(bp)
  const L = t.layout
  const sz = (todays: number): string => `<w:sz w:val="${t.size(todays)}"/><w:szCs w:val="${t.size(todays)}"/>`
  const bodyStyle: DocxBodyStyle = {
    body: { font: t.face('Georgia'), colorHex: '1E293B', sz: t.size(22) },
    heading: { font: t.face('Calibri'), colorHex: '0F172A', sz: t.size(24), bold: true },
    spacing: t.spacing(0, 160, 320),
    // A stated line spacing reaches lists and headings inside the text too
    ...(L.line !== null
      ? { itemSpacing: t.spacing(0, 80, 320), headingSpacing: t.spacing(200, 100, 276), firstLineIndent: STATED_FIRST_LINE_INDENT }
      : {})
  }
  // A title page: the title block centred on a page of its own
  const center = L.titlePage ? '<w:jc w:val="center"/>' : ''
  const titleSpacing = L.titlePage ? `<w:spacing w:before="2880" w:after="0"${L.line !== null ? ` w:line="${L.line}"` : ' w:line="264"'} w:lineRule="auto"/>` : t.spacing(0, 60, 264)

  const paras: string[] = [
    // Title header block with navy bottom rule
    `<w:p>` +
      `<w:pPr><w:pStyle w:val="Title"/>${titleSpacing}${center}</w:pPr>` +
      `<w:r><w:rPr>${t.fonts('Calibri')}<w:b/><w:color w:val="0F172A"/>${sz(40)}</w:rPr><w:t>${xmlEsc(visibleText(bp.title))}</w:t></w:r>` +
      `</w:p>`,
    `<w:p>` +
      `<w:pPr><w:pStyle w:val="Subtitle"/>${t.spacing(0, 280, 276)}<w:pBdr><w:bottom w:val="single" w:sz="18" w:space="10" w:color="1E293B"/></w:pBdr>${center}</w:pPr>` +
      `<w:r><w:rPr>${t.fonts('Calibri')}<w:i/><w:color w:val="475569"/>${sz(22)}</w:rPr><w:t>${xmlEsc(visibleText(subtitleLine))}</w:t></w:r>` +
      `</w:p>`,
    L.titlePage ? `<w:p><w:r><w:br w:type="page"/></w:r></w:p>` : ''
  ]

  // A recording's sheet lists each segment's talking points first (the script file holds the spoken
  // words), then any written sections: nothing the writer produced is left out of both files.
  const talkingPoints: DeliverableSectionSpec[] =
    bp.kind === 'video-script' && bp.sections.length > 0
      ? bp.slides
          .filter((s) => s.bullets.length > 0)
          .map((s) => ({ heading: s.heading, paragraphs: s.bullets.map((b) => `• ${b}`) }))
      : []
  const effectiveSections: DeliverableSectionSpec[] =
    bp.sections.length > 0
      ? [...talkingPoints, ...bp.sections]
      : bp.slides.map((s) => ({
          heading: s.heading,
          paragraphs: [
            ...(s.bullets.length > 0 ? s.bullets.map((b) => `• ${b}`) : []),
            ...(s.speakerNotes ? [s.speakerNotes] : [])
          ]
        }))

  for (const sec of effectiveSections) {
    paras.push(
      `<w:p>` +
        `<w:pPr><w:pStyle w:val="Heading1"/><w:keepNext/>${t.spacing(320, 120, 276)}<w:pBdr><w:bottom w:val="single" w:sz="4" w:space="4" w:color="CBD5E1"/></w:pBdr></w:pPr>` +
        `<w:r><w:rPr>${t.fonts('Calibri')}<w:b/><w:color w:val="0F172A"/>${sz(28)}</w:rPr><w:t>${xmlEsc(visibleText(sec.heading))}</w:t></w:r>` +
        `</w:p>`
    )
    for (const rawP of sec.paragraphs) {
      const text = String(rawP || '').trim()
      if (!text) continue
      // The app's own bullet sign (talking points): one hanging paragraph, inline markup as runs
      const ownBullet = /^[•▪▸]\s+/.exec(text)
      if (ownBullet) {
        paras.push(
          `<w:p>` +
            `<w:pPr><w:pStyle w:val="Normal"/>${bodyStyle.spacing}<w:ind w:left="480" w:hanging="240"/></w:pPr>` +
            docxRunsXml([{ text: '•  ' }, ...parseInlineMarkup(text.slice(ownBullet[0].length))], ctx, bodyStyle.body) +
            `</w:p>`
        )
        continue
      }
      // The writer's markup as Word paragraphs, lists, tables and runs
      const blocks = parseMarkup(text)
      if (blocks && blocks.length > 0) {
        paras.push(docxBlocksXml(blocks, ctx, bodyStyle))
        continue
      }
      // Text that cannot be carried faithfully goes in as it is
      const isBullet = /^-\s+/.test(text)
      const indXml = isBullet ? `<w:ind w:left="480" w:hanging="240"/>` : L.line !== null ? `<w:ind w:firstLine="${STATED_FIRST_LINE_INDENT}"/>` : ''
      paras.push(
        `<w:p>` +
          `<w:pPr><w:pStyle w:val="Normal"/>${t.spacing(0, 160, 320)}${indXml}</w:pPr>` +
          `<w:r><w:rPr>${t.fonts('Georgia')}<w:color w:val="1E293B"/>${sz(22)}</w:rPr><w:t xml:space="preserve">${xmlEsc(text)}</w:t></w:r>` +
          `</w:p>`
      )
    }
  }

  if (bp.citations.length > 0) {
    paras.push(
      `<w:p>` +
        `<w:pPr><w:pStyle w:val="Heading1"/><w:keepNext/>${t.spacing(360, 140, 276)}<w:pBdr><w:bottom w:val="single" w:sz="4" w:space="4" w:color="CBD5E1"/></w:pBdr></w:pPr>` +
        `<w:r><w:rPr>${t.fonts('Calibri')}<w:b/><w:color w:val="0F172A"/>${sz(28)}</w:rPr><w:t>References</w:t></w:r>` +
        `</w:p>`
    )
    for (const rawCite of bp.citations) {
      const cite = String(rawCite || '').replace(/^[•▪▸\-]\s*/, '').trim()
      if (!cite) continue
      paras.push(
        `<w:p>` +
          `<w:pPr><w:pStyle w:val="Reference"/>${t.spacing(0, 120, 300)}<w:ind w:left="720" w:hanging="720"/></w:pPr>` +
          docxRunsXml(parseInlineMarkup(cite), ctx, { font: t.face('Georgia'), colorHex: '1E293B', sz: t.size(21) }) +
          `</w:p>`
      )
    }
  }

  const m = L.marginTwips
  const sectPr =
    `<w:sectPr>` +
    `<w:pgSz w:w="12240" w:h="15840"/>` +
    `<w:pgMar w:top="${m}" w:right="${m}" w:bottom="${m}" w:left="${m}" w:header="720" w:footer="720" w:gutter="0"/>` +
    `</w:sectPr>`

  return createZipBuffer([
    {
      name: '[Content_Types].xml',
      content:
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
        `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        `<Default Extension="xml" ContentType="application/xml"/>` +
        `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>` +
        `<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>` +
        (ctx.usesLists ? `<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>` : '') +
        `</Types>`
    },
    {
      name: '_rels/.rels',
      content:
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
        `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>` +
        `</Relationships>`
    },
    {
      name: 'word/_rels/document.xml.rels',
      content:
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
        `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
        (ctx.usesLists ? `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>` : '') +
        docxLinkRelsXml(ctx) +
        `</Relationships>`
    },
    {
      name: 'word/styles.xml',
      content: buildDocxStylesXml(t)
    },
    ...(ctx.usesLists ? [{ name: 'word/numbering.xml', content: docxNumberingXml(ctx) }] : []),
    {
      name: 'word/document.xml',
      content:
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
        `<w:body>${paras.filter(Boolean).join('')}${sectPr}</w:body></w:document>`
    }
  ])
}

export function buildSpeakerScriptMarkdown(bp: DeliverableBlueprint): string {
  const isVideo = bp.kind === 'video-script'
  const isStudyGuide = bp.kind === 'study-guide'
  const headerSuffix = isStudyGuide
    ? 'Quick-Review Study Cues'
    : 'Teleprompter Speaker Script'
  const cuePrefix = isStudyGuide ? 'Part' : isVideo ? 'Segment' : 'Slide'

  const spokenWords = bp.slides.reduce(
    (sum, s) => sum + countWords(s.speakerNotes || s.bullets.join(' ')),
    0
  )
  const estMinutes = spokenWords >= 60 ? Math.max(1, Math.round(spokenWords / 135)) : 0

  const lines: string[] = [
    `# ${bp.title} — ${headerSuffix}`,
    bp.subtitle ? `_${bp.subtitle}_` : '',
    !isStudyGuide && estMinutes > 0
      ? `**Estimated Delivery:** ~${estMinutes} min (${spokenWords} spoken words at ~135 WPM)`
      : '',
    '',
    '---',
    ''
  ]
  if (bp.slides.length > 0) {
    bp.slides.forEach((s, idx) => {
      const kickerPrefix = s.kicker ? `[${s.kicker.toUpperCase()}] ` : ''
      lines.push(
        `## ${cuePrefix} ${idx + 1}: ${kickerPrefix}${s.heading}`,
        '',
        s.speakerNotes || s.bullets.join(' '),
        '',
        ''
      )
    })
  } else if (bp.sections.length > 0) {
    bp.sections.forEach((sec, idx) => {
      lines.push(`## ${cuePrefix} ${idx + 1}: ${sec.heading}`, '', sec.paragraphs.join('\n\n'), '', '')
    })
  }
  if (bp.citations.length > 0) {
    lines.push('## References', ...bp.citations.map((c) => `- ${c}`), '')
  }
  // After the spoken text: a student reads this file aloud from its first line
  if (bp.humanStepsRemaining.length > 0) {
    lines.push('---', '', '## Remaining Manual Steps Before Submission', ...bp.humanStepsRemaining.map((s, idx) => `${idx + 1}. ${s}`), '')
  }
  return lines.join('\n')
}
