import { parseMarkup } from '../../format/markup'
import { pptxNotesParasXml } from '../../format/markup-office'
import { RenderedSlideSpec, buildBulletListXml, buildCalloutBannerXml, buildMetricsLayoutXml, buildPlainParaXml, buildRectShapeXml, buildTableGraphicFrameXml, buildTextBoxXml, fitBulletFontSize, fitFontSizeToBox, fitTextToBox, shortenAtWordBoundary, xmlEsc } from './deliverable-pptx-shapes'
import { DeliverableProcessStep, DeliverableSlideLayout } from './deliverable-types'

export function leadWithHeading(callout?: string, heading?: string): string {
  const c = (callout || '').trim()
  const h = (heading || '').trim()
  return c ? (h ? `${h}: ${c}` : c) : ''
}

export function buildPointsStripXml(
  nextId: () => number,
  x: number,
  y: number,
  cx: number,
  cy: number,
  leadText: string,
  bullets: string[]
): string {
  const boxCx = cx - 420000
  const boxCy = cy - 160000
  const sz = fitFontSizeToBox(
    [...(leadText ? [leadText] : []), ...bullets.map((b) => `▸  ${b}`)],
    boxCx,
    boxCy,
    1300,
    950,
    { linePct: 112000, spcBefPts: 3, indentEmu: 240000 }
  )
  return (
    buildRectShapeXml(nextId(), 'Points Card', x, y, cx, cy, 'EFF6FF', { borderHex: 'BFDBFE', borderW: 12700, round: true }) +
    buildRectShapeXml(nextId(), 'Points Stripe', x, y, 95000, cy, '2563EB') +
    buildTextBoxXml(
      nextId(),
      'Points',
      x + 300000,
      y + 80000,
      boxCx,
      boxCy,
      (leadText ? buildPlainParaXml(leadText, { sz, colorHex: '0F172A', bold: true, linePct: 112000 }) : '') +
        (bullets.length > 0
          ? buildBulletListXml(bullets, { sz, colorHex: '1E293B', markerHex: '2563EB', spcBef: 300, linePct: 112000 })
          : ''),
      { anchor: 'ctr', lIns: 0, rIns: 0, tIns: 0, bIns: 0 }
    )
  )
}

export function buildProcessLayoutXml(
  nextId: () => number,
  steps: DeliverableProcessStep[],
  synthesis?: string,
  bullets: string[] = [],
  synthesisHeading?: string
): string {
  const cards = steps.slice(0, 4)
  const n = Math.max(1, cards.length)
  const zoneX = 685800
  const zoneW = 10820400
  const gap = 300000
  const cardW = Math.round((zoneW - gap * (n - 1)) / n)
  const points = bullets.map((b) => b.trim()).filter(Boolean)
  const hasSynthesis = Boolean(synthesis?.trim()) || points.length > 0
  const cardsY = 1620000
  const cardsH = hasSynthesis ? 3340000 : 4420000
  const shapes: string[] = []

  cards.forEach((step, idx) => {
    const x = zoneX + idx * (cardW + gap)
    const stepTitle = fitTextToBox(String(step.stepTitle || ''), cardW - 240000, 640000, 1400, 1050, { bold: true, linePct: 108000 })
    const stepDetail = fitTextToBox(String(step.detail || ''), cardW - 300000, cardsH - 1760000, 1150, 850, { linePct: 118000 })
    shapes.push(
      buildRectShapeXml(nextId(), `Step Card ${idx + 1}`, x, cardsY, cardW, cardsH, 'FFFFFF', {
        borderHex: 'E2E8F0',
        borderW: 12700,
        round: true
      })
    )
    shapes.push(buildRectShapeXml(nextId(), `Step Stripe ${idx + 1}`, x, cardsY, cardW, 60000, '38BDF8'))
    const badgeW = 560000
    const badgeX = x + Math.round((cardW - badgeW) / 2)
    const badgeY = cardsY + 230000
    shapes.push(
      buildRectShapeXml(nextId(), `Step Badge ${idx + 1}`, badgeX, badgeY, badgeW, badgeW, '0F172A', {
        round: true
      })
    )
    shapes.push(
      buildTextBoxXml(
        nextId(),
        `Step Number ${idx + 1}`,
        badgeX,
        badgeY,
        badgeW,
        badgeW,
        buildPlainParaXml(String(idx + 1).padStart(2, '0'), {
          sz: 1800,
          colorHex: 'FFFFFF',
          bold: true,
          algn: 'ctr'
        }),
        { anchor: 'ctr', lIns: 0, rIns: 0, tIns: 0, bIns: 0 }
      )
    )
    shapes.push(
      buildTextBoxXml(
        nextId(),
        `Step Title ${idx + 1}`,
        x + 120000,
        cardsY + 920000,
        cardW - 240000,
        640000,
        buildPlainParaXml(stepTitle.text, {
          sz: stepTitle.sz,
          colorHex: '0F172A',
          bold: true,
          algn: 'ctr',
          linePct: 108000
        }),
        { anchor: 'ctr', lIns: 0, rIns: 0, tIns: 0, bIns: 0 }
      )
    )
    shapes.push(
      buildTextBoxXml(
        nextId(),
        `Step Detail ${idx + 1}`,
        x + 150000,
        cardsY + 1600000,
        cardW - 300000,
        cardsH - 1760000,
        buildPlainParaXml(stepDetail.text, {
          sz: stepDetail.sz,
          colorHex: '475569',
          algn: 'ctr',
          linePct: 118000
        }),
        { anchor: 't', lIns: 0, rIns: 0, tIns: 0, bIns: 0 }
      )
    )
    if (idx < n - 1) {
      shapes.push(
        buildTextBoxXml(
          nextId(),
          `Step Chevron ${idx + 1}`,
          x + cardW,
          cardsY + Math.round(cardsH / 2) - 320000,
          gap,
          640000,
          buildPlainParaXml('›', { sz: 2800, colorHex: '94A3B8', bold: true, algn: 'ctr' }),
          { anchor: 'ctr', lIns: 0, rIns: 0, tIns: 0, bIns: 0 }
        )
      )
    }
  })

  if (points.length > 0) {
    // The model's bullets for a process slide sit with the synthesis (previously dropped —
    // caught by the output-integrity check on a live run)
    shapes.push(buildPointsStripXml(nextId, zoneX, 5160000, zoneW, 1000000, leadWithHeading(synthesis, synthesisHeading), points))
  } else if (hasSynthesis && synthesis) {
    shapes.push(
      buildCalloutBannerXml(nextId, zoneX, 5160000, zoneW, 940000, synthesisHeading?.trim() || 'Synthesis', synthesis.trim(), 'light')
    )
  }
  return shapes.join('')
}

export function buildNotesSlideXml(notesText: string): string {
  const paragraphs = notesText
    .split(/\n+/)
    .map((p) => p.trim())
    .filter(Boolean)
  // The writer's markup as paragraphs and runs; text that cannot be carried faithfully goes in as it is
  const blocks = parseMarkup(notesText)
  const parasXml =
    blocks && blocks.length > 0
      ? pptxNotesParasXml(blocks, { sz: 1200 })
      : paragraphs.length > 0
        ? paragraphs
            .map(
              (p) =>
                `<a:p><a:r><a:rPr lang="en-US" sz="1200"/><a:t>${xmlEsc(p)}</a:t></a:r></a:p>`
            )
            .join('')
        : `<a:p><a:endParaRPr lang="en-US"/></a:p>`

  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<p:notes xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">` +
    `<p:cSld><p:spTree>` +
    `<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>` +
    `<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>` +
    `<p:sp>` +
    `<p:nvSpPr><p:cNvPr id="2" name="Slide Image Placeholder 1"/><p:cNvSpPr><a:spLocks noGrp="1" noRot="1" noChangeAspect="1"/></p:cNvSpPr><p:nvPr><p:ph type="sldImg"/></p:nvPr></p:nvSpPr>` +
    `<p:spPr><a:xfrm><a:off x="1143000" y="685800"/><a:ext cx="4572000" cy="2571750"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>` +
    `</p:sp>` +
    `<p:sp>` +
    `<p:nvSpPr><p:cNvPr id="3" name="Notes Placeholder 2"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr>` +
    `<p:spPr><a:xfrm><a:off x="685800" y="3657600"/><a:ext cx="5486400" cy="4800600"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>` +
    `<p:txBody><a:bodyPr wrap="square"/><a:lstStyle/>${parasXml}</p:txBody>` +
    `</p:sp>` +
    `</p:spTree></p:cSld>` +
    `<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>` +
    `</p:notes>`
  )
}

export function buildContentSlideXml(
  s: RenderedSlideSpec,
  slideIndex: number,
  totalSlides: number,
  deckTitle: string
): string {
  let idSeq = 2
  const nextId = (): number => idSeq++
  const shapes: string[] = []

  // Top slim navy accent bar + sky highlight bar
  shapes.push(buildRectShapeXml(nextId(), 'Top Accent Bar', 0, 0, 12192000, 115000, '1E293B'))
  shapes.push(buildRectShapeXml(nextId(), 'Top Accent Highlight', 0, 0, 2900000, 115000, '38BDF8'))

  // Uppercase category kicker
  const kickerLabel = (
    s.kicker ||
    (s.isReferences ? 'BIBLIOGRAPHY & SOURCES' : `SECTION ${String(slideIndex).padStart(2, '0')}`)
  ).toUpperCase()
  shapes.push(
    buildTextBoxXml(
      nextId(),
      'Kicker',
      685800,
      235000,
      10820400,
      280000,
      buildPlainParaXml(fitTextToBox(kickerLabel, 10820400, 280000, 1050, 800, { caps: true }).text, {
        sz: fitTextToBox(kickerLabel, 10820400, 280000, 1050, 800, { caps: true }).sz,
        colorHex: '2563EB',
        bold: true
      }),
      { lIns: 0, rIns: 0, tIns: 0, bIns: 0 }
    )
  )

  // Bold dark slate slide title
  const titleSz = fitFontSizeToBox([s.title], 10820400, 740000, s.title.length > 56 ? 2300 : 2650, 1700, {
    bold: true,
    linePct: 110000
  })
  shapes.push(
    buildTextBoxXml(
      nextId(),
      'Title',
      685800,
      515000,
      10820400,
      740000,
      buildPlainParaXml(s.title, { sz: titleSz, colorHex: '0F172A', bold: true, linePct: 110000 }),
      { anchor: 'ctr', lIns: 0, rIns: 0, tIns: 0, bIns: 0 }
    )
  )

  // Subtle divider line
  shapes.push(buildRectShapeXml(nextId(), 'Header Divider', 685800, 1320000, 10820400, 16000, 'CBD5E1'))

  // Determine effective layout safely
  const hasValidTable =
    Array.isArray(s.tableRows) &&
    s.tableRows.length >= 2 &&
    s.tableRows.some((r) => Array.isArray(r) && r.filter(Boolean).length >= 2)
  const hasValidMetrics =
    Array.isArray(s.metrics) &&
    s.metrics.some((m) => m && String(m.value || '').trim() && String(m.label || '').trim())
  const hasValidSteps =
    Array.isArray(s.steps) &&
    s.steps.filter((st) => st && String(st.stepTitle || '').trim()).length >= 2
  let effectiveLayout: DeliverableSlideLayout = s.layout
  if (effectiveLayout === 'table' && !hasValidTable) effectiveLayout = 'bullets'
  if (effectiveLayout === 'metrics' && !hasValidMetrics) effectiveLayout = 'bullets'
  if (effectiveLayout === 'process' && !hasValidSteps) effectiveLayout = 'bullets'
  // A plain slide the model gave a second column (and column headings) is a two-column slide: the
  // bullets/callout renderers have nowhere to put them, so they'd be silently dropped (live D1 re-run).
  const rightItemCount = (s.rightColumn || []).filter((x) => x && x.trim()).length
  if ((effectiveLayout === 'bullets' || effectiveLayout === 'callout') && rightItemCount >= 1) effectiveLayout = 'two-column'

  if (s.isReferences) {
    shapes.push(
      buildRectShapeXml(nextId(), 'References Card', 685800, 1520000, 10820400, 4640000, 'FFFFFF', {
        borderHex: 'E2E8F0',
        borderW: 12700,
        round: true
      })
    )
    const refSz = fitFontSizeToBox(s.bullets, 10420000, 4300000, s.bullets.length >= 7 ? 1200 : 1350, 900, {
      linePct: 118000,
      spcBefPts: 8
    })
    const refParas = s.bullets
      .map((cite, idx) =>
        buildPlainParaXml(cite, {
          sz: refSz,
          colorHex: '334155',
          spcBef: idx === 0 ? 0 : 800,
          linePct: 118000
        })
      )
      .join('')
    shapes.push(
      buildTextBoxXml(nextId(), 'References List', 880000, 1690000, 10420000, 4300000, refParas)
    )
  } else if (effectiveLayout === 'table' && s.tableRows) {
    const hasCallout = Boolean(s.callout?.trim())
    const tableBullets = s.bullets.map((b) => b.trim()).filter(Boolean)
    if (tableBullets.length > 0) {
      // The model's summary points for the table get a fitted strip under it (previously they
      // were silently left off table slides — caught by the output-integrity check).
      const stripCy = 1380000
      const stripY = 6180000 - stripCy
      const tableCy = stripY - 160000 - 1540000
      shapes.push(buildTableGraphicFrameXml(nextId(), 685800, 1540000, 10820400, tableCy, s.tableRows))
      shapes.push(
        buildPointsStripXml(nextId, 685800, stripY, 10820400, stripCy, hasCallout ? leadWithHeading(s.callout, s.calloutHeading) : '', tableBullets)
      )
    } else {
      const tableCy = hasCallout ? 3440000 : 4580000
      shapes.push(buildTableGraphicFrameXml(nextId(), 685800, 1540000, 10820400, tableCy, s.tableRows))
      if (hasCallout && s.callout) {
        shapes.push(
          buildCalloutBannerXml(
            nextId,
            685800,
            5140000,
            10820400,
            1020000,
            s.calloutHeading?.trim() || 'Key Takeaway',
            s.callout.trim(),
            'light'
          )
        )
      }
    }
  } else if (effectiveLayout === 'two-column') {
    const explicitRight = (s.rightColumn || []).map((x) => x.trim()).filter(Boolean)
    const leftItems =
      explicitRight.length > 0
        ? s.bullets
        : s.bullets.slice(0, Math.ceil(s.bullets.length / 2))
    const rightItems =
      explicitRight.length > 0
        ? explicitRight
        : s.bullets.slice(Math.ceil(s.bullets.length / 2))

    // Dynamic, slide-specific column headings (NEVER hardcoded template labels).
    // When omitted, render no boilerplate header and give the bullets the full card height.
    const leftLabel = s.leftHeading?.trim()
    const rightLabel = s.rightHeading?.trim()
    // A callout (e.g. a required mission statement) gets its own banner under the columns when the
    // right column already holds the model's own points — previously it was silently dropped.
    const twoColCallout = explicitRight.length > 0 && s.callout?.trim() ? s.callout.trim() : ''
    const bannerSpace = twoColCallout ? 1160000 : 0
    const cardCy = 4640000 - bannerSpace
    const leftBulletsY = leftLabel ? 2030000 : 1760000
    const leftBulletsCy = (leftLabel ? 3960000 : 4230000) - bannerSpace
    const rightBulletsY = rightLabel ? 2030000 : 1760000
    const rightBulletsCy = (rightLabel ? 3960000 : 4230000) - bannerSpace

    // Left white card
    shapes.push(
      buildRectShapeXml(nextId(), 'Left Column Card', 685800, 1520000, 5240000, cardCy, 'FFFFFF', {
        borderHex: 'E2E8F0',
        borderW: 12700,
        round: true
      })
    )
    if (leftLabel) {
      shapes.push(
        buildTextBoxXml(
          nextId(),
          'Left Column Header',
          880000,
          1690000,
          4850000,
          300000,
          buildPlainParaXml(fitTextToBox(leftLabel.toUpperCase(), 4850000, 300000, 1050, 800, { caps: true }).text, {
            sz: fitTextToBox(leftLabel.toUpperCase(), 4850000, 300000, 1050, 800, { caps: true }).sz,
            colorHex: '475569',
            bold: true
          }),
          { lIns: 0, rIns: 0, tIns: 0, bIns: 0 }
        )
      )
    }
    shapes.push(
      buildTextBoxXml(
        nextId(),
        'Left Column Bullets',
        880000,
        leftBulletsY,
        4850000,
        leftBulletsCy,
        buildBulletListXml(leftItems, {
          sz: fitBulletFontSize(leftItems, 4850000, leftBulletsCy, true, 1100),
          colorHex: '1E293B',
          markerHex: '2563EB',
          spcBef: 1100
        }),
        { lIns: 0, rIns: 0, tIns: 0, bIns: 0 }
      )
    )

    // Right accented card (#EFF6FF with #3B82F6 left stripe)
    shapes.push(
      buildRectShapeXml(nextId(), 'Right Column Card', 6266000, 1520000, 5240200, cardCy, 'EFF6FF', {
        borderHex: 'BFDBFE',
        borderW: 12700,
        round: true
      })
    )
    shapes.push(buildRectShapeXml(nextId(), 'Right Accent Stripe', 6266000, 1520000, 92000, cardCy, '3B82F6'))
    if (rightLabel) {
      shapes.push(
        buildTextBoxXml(
          nextId(),
          'Right Column Header',
          6520000,
          1690000,
          4780000,
          300000,
          buildPlainParaXml(fitTextToBox(rightLabel.toUpperCase(), 4780000, 300000, 1050, 800, { caps: true }).text, {
            sz: fitTextToBox(rightLabel.toUpperCase(), 4780000, 300000, 1050, 800, { caps: true }).sz,
            colorHex: '1D4ED8',
            bold: true
          }),
          { lIns: 0, rIns: 0, tIns: 0, bIns: 0 }
        )
      )
    }
    const rightBodyItems = rightItems.length > 0 ? rightItems : s.callout ? [s.callout] : []
    shapes.push(
      buildTextBoxXml(
        nextId(),
        'Right Column Bullets',
        6520000,
        rightBulletsY,
        4780000,
        rightBulletsCy,
        buildBulletListXml(rightBodyItems, {
          sz: fitBulletFontSize(rightBodyItems, 4780000, rightBulletsCy, true, 1100),
          colorHex: '1E293B',
          markerHex: '1D4ED8',
          marker: '▪  ',
          spcBef: 1100
        }),
        { lIns: 0, rIns: 0, tIns: 0, bIns: 0 }
      )
    )
    if (twoColCallout) {
      shapes.push(
        buildCalloutBannerXml(
          nextId,
          685800,
          1520000 + cardCy + 140000,
          10820400,
          1020000,
          s.calloutHeading?.trim() || 'Key Takeaway',
          twoColCallout,
          'light'
        )
      )
    }
  } else if (effectiveLayout === 'metrics') {
    shapes.push(buildMetricsLayoutXml(nextId, s.metrics || [], s.bullets, leadWithHeading(s.callout, s.calloutHeading)))
  } else if (effectiveLayout === 'process') {
    shapes.push(buildProcessLayoutXml(nextId, s.steps || [], s.callout, s.bullets, s.calloutHeading))
  } else if (effectiveLayout === 'callout') {
    const heroText = (s.callout || s.bullets[0] || s.title).trim()
    const supportingBullets = s.callout ? s.bullets : s.bullets.slice(1)
    const calloutLabel = s.calloutHeading?.trim() || s.kicker?.trim() || 'Key Argument'
    shapes.push(
      buildCalloutBannerXml(
        nextId,
        685800,
        1520000,
        10820400,
        1620000,
        calloutLabel,
        heroText,
        'navy'
      )
    )
    shapes.push(
      buildRectShapeXml(nextId(), 'Supporting Card', 685800, 3320000, 10820400, 2840000, 'FFFFFF', {
        borderHex: 'E2E8F0',
        borderW: 12700,
        round: true
      })
    )
    shapes.push(
      buildTextBoxXml(
        nextId(),
        'Supporting Points',
        900000,
        3490000,
        10390000,
        2500000,
        buildBulletListXml(supportingBullets.length > 0 ? supportingBullets : s.bullets, {
          sz: fitBulletFontSize(supportingBullets.length > 0 ? supportingBullets : s.bullets, 10390000, 2500000, true, 900),
          colorHex: '1E293B',
          markerHex: '2563EB',
          spcBef: 900
        }),
        { lIns: 0, rIns: 0, tIns: 0, bIns: 0 }
      )
    )
  } else {
    // Default 'bullets' layout (+ optional bottom takeaway pill)
    const hasCallout = Boolean(s.callout?.trim())
    const cardCy = hasCallout ? 3440000 : 4640000
    shapes.push(
      buildRectShapeXml(nextId(), 'Bullets Card', 685800, 1520000, 10820400, cardCy, 'FFFFFF', {
        borderHex: 'E2E8F0',
        borderW: 12700,
        round: true
      })
    )
    shapes.push(
      buildTextBoxXml(
        nextId(),
        'Bullets Body',
        900000,
        1710000,
        10390000,
        cardCy - 360000,
        buildBulletListXml(s.bullets, {
          sz: fitBulletFontSize(s.bullets, 10390000, cardCy - 360000, hasCallout, hasCallout ? 900 : 1200),
          colorHex: '1E293B',
          markerHex: '2563EB',
          spcBef: hasCallout ? 900 : 1200
        }),
        { lIns: 0, rIns: 0, tIns: 0, bIns: 0 }
      )
    )
    if (hasCallout && s.callout) {
      shapes.push(
        buildCalloutBannerXml(
          nextId,
          685800,
          5140000,
          10820400,
          1020000,
          s.calloutHeading?.trim() || 'Key Takeaway',
          s.callout.trim(),
          'light'
        )
      )
    }
  }

  // Subtle footer with deck title + slide number (N / Total)
  shapes.push(
    buildTextBoxXml(
      nextId(),
      'Footer Title',
      685800,
      6350000,
      9100000,
      320000,
      buildPlainParaXml(shortenAtWordBoundary(deckTitle, 110), { sz: 950, colorHex: '64748B' }),
      { lIns: 0, rIns: 0, tIns: 0, bIns: 0 }
    )
  )
  shapes.push(
    buildTextBoxXml(
      nextId(),
      'Slide Number',
      9900000,
      6350000,
      1606200,
      320000,
      buildPlainParaXml(`${slideIndex + 1} / ${totalSlides}`, {
        sz: 950,
        colorHex: '475569',
        bold: true,
        algn: 'r'
      }),
      { lIns: 0, rIns: 0, tIns: 0, bIns: 0 }
    )
  )

  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">` +
    `<p:cSld>` +
    `<p:bg><p:bgPr><a:solidFill><a:srgbClr val="F8FAFC"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>` +
    `<p:spTree>` +
    `<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>` +
    `<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>` +
    shapes.join('') +
    `</p:spTree></p:cSld>` +
    `<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>` +
    `</p:sld>`
  )
}
