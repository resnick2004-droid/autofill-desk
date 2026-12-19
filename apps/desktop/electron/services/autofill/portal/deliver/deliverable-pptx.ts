import { createZipBuffer } from '../../format/zip-write'
import { RenderedSlideSpec, buildPlainParaXml, buildRectShapeXml, buildTextBoxXml, buildThemeXml, fitFontSizeToBox } from './deliverable-pptx-shapes'
import { buildContentSlideXml, buildNotesSlideXml } from './deliverable-pptx-slides'
import { DeliverableBlueprint } from './deliverable-types'

export function buildCoverSlideXml(bp: DeliverableBlueprint, totalSlides: number): string {
  const dateLabel = new Date().toLocaleDateString('en-US', { month: 'long', year: 'numeric' })
  // Auto-scale the title across four tiers so even long titles never overflow the canvas.
  const titleLen = bp.title.length
  const tierSz = titleLen > 96 ? 2500 : titleLen > 64 ? 3000 : titleLen > 44 ? 3500 : 3900
  const titleSz = fitFontSizeToBox([bp.title], 7900000, 1980000, tierSz, 2000, { bold: true, linePct: 110000 })
  const subtitleText = bp.subtitle || 'Prepared Assignment Presentation'
  const subtitleSz = fitFontSizeToBox([subtitleText], 7700000, 1180000, 1950, 1200, { linePct: 125000 })
  // The subtitle already has its own line above; the footer carries only length and date.
  const metaText = `${totalSlides} Slides  ·  ${dateLabel}`

  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">` +
    `<p:cSld>` +
    `<p:bg><p:bgPr><a:solidFill><a:srgbClr val="0F172A"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>` +
    `<p:spTree>` +
    `<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>` +
    `<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>` +
    // Right decorative tonal panel (#1E293B) layered behind the content
    buildRectShapeXml(2, 'Right Panel', 9120000, 0, 3072000, 6858000, '1E293B') +
    // Subtle dark footer strip
    buildRectShapeXml(3, 'Footer Strip', 0, 5860000, 12192000, 998000, '1E293B') +
    // Left teal/sky vertical accent bar (#38BDF8)
    buildRectShapeXml(4, 'Left Accent Bar', 0, 0, 240000, 6858000, '38BDF8') +
    // Short horizontal accent rule above title (#0EA5E9)
    buildRectShapeXml(5, 'Accent Rule', 880000, 1560000, 1280000, 52000, '0EA5E9') +
    // Uppercase cover kicker
    buildTextBoxXml(
      6,
      'Cover Kicker',
      880000,
      1150000,
      7900000,
      320000,
      buildPlainParaXml('ACADEMIC PRESENTATION', { sz: 1200, colorHex: '38BDF8', bold: true }),
      { lIns: 0, rIns: 0, tIns: 0, bIns: 0 }
    ) +
    // Large bold white title
    buildTextBoxXml(
      7,
      'Cover Title',
      880000,
      1800000,
      7900000,
      1980000,
      buildPlainParaXml(bp.title, { sz: titleSz, colorHex: 'F8FAFC', bold: true, linePct: 110000 }),
      { anchor: 't', lIns: 0, rIns: 0, tIns: 0, bIns: 0 }
    ) +
    // Subtitle
    buildTextBoxXml(
      8,
      'Cover Subtitle',
      880000,
      3900000,
      7700000,
      1180000,
      buildPlainParaXml(subtitleText, {
        sz: subtitleSz,
        colorHex: 'CBD5E1',
        linePct: 125000
      }),
      { lIns: 0, rIns: 0, tIns: 0, bIns: 0 }
    ) +
    // Course / date metadata footer
    buildTextBoxXml(
      9,
      'Cover Metadata',
      880000,
      6120000,
      10400000,
      420000,
      buildPlainParaXml(metaText, { sz: 1150, colorHex: '94A3B8' }),
      { anchor: 'ctr', lIns: 0, rIns: 0, tIns: 0, bIns: 0 }
    ) +
    `</p:spTree></p:cSld>` +
    `<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>` +
    `</p:sld>`
  )
}

export function buildPptxBuffer(bp: DeliverableBlueprint): Buffer {
  const allSlides: RenderedSlideSpec[] = [
    {
      title: bp.title,
      bullets: [bp.subtitle || 'Prepared Assignment Presentation'],
      speakerNotes: `Welcome everyone. Today I am presenting "${bp.title}"${bp.subtitle ? ` — ${bp.subtitle}` : ''}. Let's walk through the core thesis, evidence, and key takeaways.`,
      layout: 'bullets',
      isCover: true
    },
    ...bp.slides.map((s) => ({
      title: s.heading,
      kicker: s.kicker,
      bullets: s.bullets,
      speakerNotes: s.speakerNotes || '',
      layout: s.layout || 'bullets',
      callout: s.callout,
      rightColumn: s.rightColumn,
      tableRows: s.tableRows,
      leftHeading: s.leftHeading,
      rightHeading: s.rightHeading,
      calloutHeading: s.calloutHeading,
      metrics: s.metrics,
      steps: s.steps
    }))
  ]
  if (bp.citations.length > 0) {
    allSlides.push({
      title: 'References',
      kicker: 'BIBLIOGRAPHY & SOURCES',
      bullets: bp.citations,
      speakerNotes: 'Here are the primary academic and course references supporting this presentation. Thank you for listening, and I welcome any questions.',
      layout: 'bullets',
      isReferences: true
    })
  }

  const entries: Array<{ name: string; content: string }> = []

  const contentTypesSlides = allSlides
    .map(
      (_, i) =>
        `<Override PartName="/ppt/slides/slide${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`
    )
    .join('')

  const contentTypesNotes = allSlides
    .map((s, i) =>
      s.speakerNotes.trim()
        ? `<Override PartName="/ppt/notesSlides/notesSlide${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml"/>`
        : ''
    )
    .join('')

  entries.push({
    name: '[Content_Types].xml',
    content:
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
      `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
      `<Default Extension="xml" ContentType="application/xml"/>` +
      `<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>` +
      `<Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>` +
      `<Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>` +
      `<Override PartName="/ppt/notesMasters/notesMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.notesMaster+xml"/>` +
      `<Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>` +
      contentTypesSlides +
      contentTypesNotes +
      `</Types>`
  })

  entries.push({
    name: '_rels/.rels',
    content:
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>` +
      `</Relationships>`
  })

  const sldIdLst = allSlides
    .map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 3}"/>`)
    .join('')
  entries.push({
    name: 'ppt/presentation.xml',
    content:
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">` +
      `<p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>` +
      `<p:notesMasterIdLst><p:notesMasterId r:id="rId2"/></p:notesMasterIdLst>` +
      `<p:sldIdLst>${sldIdLst}</p:sldIdLst>` +
      `<p:sldSz cx="12192000" cy="6858000"/>` +
      `<p:notesSz cx="6858000" cy="9144000"/>` +
      `</p:presentation>`
  })

  const presRels = [
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>`,
    `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesMaster" Target="notesMasters/notesMaster1.xml"/>`,
    ...allSlides.map(
      (_, i) =>
        `<Relationship Id="rId${i + 3}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${i + 1}.xml"/>`
    )
  ].join('')
  entries.push({
    name: 'ppt/_rels/presentation.xml.rels',
    content:
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${presRels}</Relationships>`
  })

  entries.push({
    name: 'ppt/theme/theme1.xml',
    content: buildThemeXml()
  })

  entries.push({
    name: 'ppt/slideMasters/slideMaster1.xml',
    content:
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<p:sldMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">` +
      `<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld>` +
      `<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>` +
      `<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>` +
      `</p:sldMaster>`
  })

  entries.push({
    name: 'ppt/slideMasters/_rels/slideMaster1.xml.rels',
    content:
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>` +
      `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/>` +
      `</Relationships>`
  })

  entries.push({
    name: 'ppt/slideLayouts/slideLayout1.xml',
    content:
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<p:sldLayout xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" type="blank">` +
      `<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld>` +
      `<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>` +
      `</p:sldLayout>`
  })

  entries.push({
    name: 'ppt/slideLayouts/_rels/slideLayout1.xml.rels',
    content:
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/>` +
      `</Relationships>`
  })

  entries.push({
    name: 'ppt/notesMasters/notesMaster1.xml',
    content:
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<p:notesMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">` +
      `<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld>` +
      `<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>` +
      `</p:notesMaster>`
  })

  entries.push({
    name: 'ppt/notesMasters/_rels/notesMaster1.xml.rels',
    content:
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/>` +
      `</Relationships>`
  })

  for (let i = 0; i < allSlides.length; i++) {
    const s = allSlides[i]
    const slideNum = i + 1
    const hasNotes = Boolean(s.speakerNotes.trim())

    entries.push({
      name: `ppt/slides/slide${slideNum}.xml`,
      content: s.isCover
        ? buildCoverSlideXml(bp, allSlides.length)
        : buildContentSlideXml(s, i, allSlides.length, bp.title)
    })

    entries.push({
      name: `ppt/slides/_rels/slide${slideNum}.xml.rels`,
      content:
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
        `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>` +
        (hasNotes
          ? `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide${slideNum}.xml"/>`
          : '') +
        `</Relationships>`
    })

    if (hasNotes) {
      entries.push({
        name: `ppt/notesSlides/notesSlide${slideNum}.xml`,
        content: buildNotesSlideXml(s.speakerNotes.trim())
      })
      entries.push({
        name: `ppt/notesSlides/_rels/notesSlide${slideNum}.xml.rels`,
        content:
          `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
          `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
          `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesMaster" Target="../notesMasters/notesMaster1.xml"/>` +
          `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="../slides/slide${slideNum}.xml"/>` +
          `</Relationships>`
      })
    }
  }

  return createZipBuffer(entries)
}
