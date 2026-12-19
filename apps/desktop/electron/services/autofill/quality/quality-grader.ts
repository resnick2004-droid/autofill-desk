/**
 * Universal Multi-Task Statistical Quality Grader (`quality/quality-grader.ts`).
 *
 * Measures every AutoFill Desk output (discussion posts, essays/papers, short answers, spoken
 * scripts, and `.pptx` slide decks) on 5 objective, repeatable KPIs with zero LLM spend:
 *   1. Rubric & Course Grounding (0–100)
 *   2. Anti-AI-Slop & Human Craft (0–100)
 *   3. Voice Fidelity Score (0–100)
 *   4. Cross-Student Independence (0–100%)
 *   5. Visual Craft & Media Density (0–100 for `.pptx`)
 */
import { inflateRawSync } from 'zlib'
import { lintAcademicProse } from '../portal/writing/prose-linter'
import {
  analyzeProseMetrics,
  buildStudentProfileFromTexts,
  type ProseGenre,
  type ProseMetricsReport,
  type RubricAnchor
} from '../portal/writing/prose-metrics'
import { computeStylometricFingerprint } from '../portal/writing/stylometry'
import { auditBodyGrounding } from '../portal/writing/grounding-audit'

export interface ProseQualityScore {
  groundingScore: number
  antiSlopScore: number
  voiceFidelityScore: number
  rubricCoverageScore: number
  /** Objective 6-signal linguistic craft score (0–100) from `prose-metrics.ts`. */
  statisticalCraftScore: number
  compositeScore: number
  clichesFound: string[]
  colonHeadingsPct: number
  burstiness: number
  /** Bidirectional MTLD lexical diversity (McCarthy & Jarvis 2010). */
  mtld: number
  /** Syntactic opener Shannon entropy in bits (`compromise` POS tags). */
  openerEntropyBits: number
  /** Formal discourse-marker density per 1,000 words. */
  discourseMarkerPer1k: number
  /** Flesch-Kincaid Grade Level (`text-readability`). */
  fleschKincaidGrade: number
  /** Passive-voice sentence share (0–100%). */
  passiveVoicePct: number
  /** Concrete specificity (entities, numbers, dates, course terms) per 100 words. */
  specificityPer100: number
  metricsReport: ProseMetricsReport
  fillerFlags: string[]
  matchedCourseTerms: number
}

export interface PptxVisualScore {
  slideCount: number
  contentSlideCount: number
  visualMediaFiles: number
  chartFiles: number
  slidesWithMediaOrChart: number
  visualMediaDensityPct: number
  avgShapesPerContentSlide: number
  avgBorderedBoxesPerSlide: number
  colonHeadlinePct: number
  allCapsKickerCount: number
  avgHeadlineWords: number
  avgWordsPerContentSlide: number
  layoutSignatureCount: number
  visualCraftScore: number
  antiSlopScore: number
  groundingScore: number
  compositeScore: number
  slideHeadlines: string[]
}

export interface CrossStudentIndependenceReport {
  /** 0–100%: higher means fewer shared 3-grams / phrases between Student A and Student B. */
  lexicalDivergencePct: number
  /** 0–100%: higher means distinct section/slide headings. */
  headlineDivergencePct: number
  /** 0–100%: higher means distinct structural arcs / opening styles / visual themes. */
  structuralDivergencePct: number
  /** Weighted overall independence score (0–100%). Target >= 70%. */
  independenceScore: number
}

const COLON_HEADLINE_RE = /^[^:]{3,48}:\s+.{6,}$/

function wordTokens(text: string): string[] {
  return String(text || '').toLowerCase().match(/[a-z0-9']+/g) ?? []
}

function ngrams(tokens: string[], n: number): Set<string> {
  const set = new Set<string>()
  for (let i = 0; i <= tokens.length - n; i++) {
    set.add(tokens.slice(i, i + n).join(' '))
  }
  return set
}

function jaccardDistancePct(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 && b.size === 0) return 0
  let inter = 0
  for (const x of a) if (b.has(x)) inter += 1
  const union = a.size + b.size - inter
  if (union === 0) return 0
  return Math.round((1 - inter / union) * 100)
}

/**
 * Computes how closely an output matches a student's `My Voice` stylometric fingerprint (0–100).
 * Returns 80 (neutral baseline) if no student samples were supplied.
 */
export function computeVoiceFidelityScore(outputText: string, voiceSamples?: string[]): number {
  const samples = (voiceSamples ?? []).filter((s) => wordTokens(s).length >= 15)
  if (samples.length === 0) return 80
  const target = computeStylometricFingerprint(samples)
  const actual = computeStylometricFingerprint([outputText])
  if (target.totalWords < 30 || actual.totalWords < 25) return 80

  const meanGap = Math.abs(actual.sentenceLengthMean - target.sentenceLengthMean)
  const burstGap = Math.abs(actual.burstiness - target.burstiness)
  const contrGap = Math.abs(actual.contractionRate - target.contractionRate)
  const fpGap = Math.abs(actual.firstPersonRate - target.firstPersonRate)

  let score = 100
  score -= Math.min(28, Math.round(meanGap * 2.4))
  score -= Math.min(26, Math.round(burstGap * 48))
  score -= Math.min(22, Math.round(contrGap * 5.5))
  score -= Math.min(14, Math.round(fpGap * 2.5))
  return Math.max(15, Math.min(100, score))
}

/** Grade any written output (discussion post, paper, essay, short answer, or speaker script). */
export function gradeProseDeliverable(params: {
  text: string
  genre?: ProseGenre
  headings?: string[]
  courseMaterials?: string
  courseSources?: Array<{ title: string }>
  voiceSamples?: string[]
  rubricKeywords?: string[]
  /** What the rubric asks for, when the assignment states it. */
  rubric?: RubricAnchor
}): ProseQualityScore {
  const lint = lintAcademicProse(params.text)
  const grounding = auditBodyGrounding({
    bodyText: params.text,
    courseMaterials: params.courseMaterials,
    courseSources: params.courseSources
  })
  const metricsReport = analyzeProseMetrics(params.text, params.genre ?? 'paper', {
    courseTerms: grounding.matchedCourseTerms,
    anchor: { rubric: params.rubric, student: buildStudentProfileFromTexts(params.voiceSamples ?? []) }
  })
  const voiceFidelityScore = computeVoiceFidelityScore(params.text, params.voiceSamples)

  const headings = (params.headings ?? []).map((h) => h.trim()).filter(Boolean)
  const colonHeadings = headings.filter((h) => COLON_HEADLINE_RE.test(h)).length
  const colonHeadingsPct = headings.length > 0 ? Math.round((colonHeadings / headings.length) * 100) : 0

  const antiSlopScore = Math.max(
    10,
    Math.min(100, lint.score - Math.round(colonHeadingsPct * 0.22))
  )

  const rubricTerms = (params.rubricKeywords ?? []).map((k) => k.toLowerCase().trim()).filter(Boolean)
  const lower = params.text.toLowerCase()
  const rubricHits = rubricTerms.filter((kw) => lower.includes(kw)).length
  const rubricCoverageScore =
    rubricTerms.length > 0 ? Math.round((rubricHits / rubricTerms.length) * 100) : 100

  const compositeScore = Math.round(
    grounding.score * 0.25 +
      antiSlopScore * 0.20 +
      metricsReport.overallScore * 0.25 +
      voiceFidelityScore * 0.15 +
      rubricCoverageScore * 0.15
  )

  return {
    groundingScore: grounding.score,
    antiSlopScore,
    voiceFidelityScore,
    rubricCoverageScore,
    statisticalCraftScore: metricsReport.overallScore,
    compositeScore,
    clichesFound: lint.clichesFound,
    colonHeadingsPct,
    burstiness: metricsReport.burstiness || lint.burstiness,
    mtld: metricsReport.mtld,
    openerEntropyBits: metricsReport.openerEntropyBits,
    discourseMarkerPer1k: metricsReport.discourseMarkerPer1k,
    fleschKincaidGrade: metricsReport.fleschKincaidGrade,
    passiveVoicePct: metricsReport.passiveVoicePct,
    specificityPer100: metricsReport.specificityPer100,
    metricsReport,
    fillerFlags: grounding.fillerFlags,
    matchedCourseTerms: grounding.matchedCourseTerms.length
  }
}

/** Lightweight ZIP entry extractor (pure Node zlib, zero external unzip binary). */
function readZipEntries(buf: Buffer): Map<string, Buffer> {
  const entries = new Map<string, Buffer>()
  // Locate End of Central Directory (0x06054b50)
  let eocd = -1
  for (let i = Math.max(0, buf.length - 65558); i <= buf.length - 22; i++) {
    if (buf.readUInt32LE(i) === 0x06054b50) eocd = i
  }
  if (eocd < 0) return entries

  const cdCount = buf.readUInt16LE(eocd + 10)
  let offset = buf.readUInt32LE(eocd + 16)

  for (let idx = 0; idx < cdCount && offset + 46 <= buf.length; idx++) {
    if (buf.readUInt32LE(offset) !== 0x02014b50) break
    const method = buf.readUInt16LE(offset + 10)
    const compSize = buf.readUInt32LE(offset + 20)
    const nameLen = buf.readUInt16LE(offset + 28)
    const extraLen = buf.readUInt16LE(offset + 30)
    const commentLen = buf.readUInt16LE(offset + 32)
    const localOffset = buf.readUInt32LE(offset + 42)
    const name = buf.subarray(offset + 46, offset + 46 + nameLen).toString('utf8')
    offset += 46 + nameLen + extraLen + commentLen

    if (name.endsWith('/')) continue
    if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== 0x04034b50) continue
    const lNameLen = buf.readUInt16LE(localOffset + 26)
    const lExtraLen = buf.readUInt16LE(localOffset + 28)
    const dataStart = localOffset + 30 + lNameLen + lExtraLen
    const raw = buf.subarray(dataStart, dataStart + compSize)
    try {
      const content = method === 8 ? inflateRawSync(raw) : method === 0 ? raw : Buffer.alloc(0)
      entries.set(name, content)
    } catch {
      // Skip malformed zip entry
    }
  }
  return entries
}

function decodeXmlEntities(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
}

function extractParagraphTexts(xml: string): string[] {
  const paras: string[] = []
  for (const pMatch of xml.matchAll(/<a:p\b[^>]*>([\s\S]*?)<\/a:p>/g)) {
    const runs = [...pMatch[1].matchAll(/<a:t[^>]*>([\s\S]*?)<\/a:t>/g)].map((m) =>
      decodeXmlEntities(m[1])
    )
    const text = runs.join('').replace(/\s+/g, ' ').trim()
    if (text) paras.push(text)
  }
  return paras
}

/**
 * Inspects a real `.pptx` buffer's OOXML internals (`ppt/slides/*.xml`, `ppt/media/*`, `ppt/charts/*`)
 * to produce objective visual craft, anti-slop, media density, and grounding metrics.
 */
export function gradePptxBuffer(
  pptxBuf: Buffer,
  opts?: { courseMaterials?: string; courseSources?: Array<{ title: string }> }
): PptxVisualScore {
  const entries = readZipEntries(pptxBuf)
  const slideNames = [...entries.keys()]
    .filter((k) => /^ppt\/slides\/slide\d+\.xml$/.test(k))
    .sort((a, b) => {
      const na = Number(a.match(/slide(\d+)\.xml$/)?.[1] || 0)
      const nb = Number(b.match(/slide(\d+)\.xml$/)?.[1] || 0)
      return na - nb
    })

  const visualMediaFiles = [...entries.keys()].filter((k) =>
    /^ppt\/media\/.+\.(?:png|jpe?g|webp|svg|gif)$/i.test(k)
  ).length
  let chartFiles = [...entries.keys()].filter((k) =>
    /^ppt\/charts\/chart\d+\.xml$/i.test(k)
  ).length

  const slideHeadlines: string[] = []
  const allBodyTexts: string[] = []
  const layoutSignatures = new Set<string>()

  let slidesWithMediaOrChart = 0
  let totalShapes = 0
  let totalBorderedBoxes = 0
  let allCapsKickerCount = 0
  let colonHeadlineCount = 0
  let headlineWordsSum = 0
  let totalContentWords = 0
  let contentSlideCount = 0

  for (let i = 0; i < slideNames.length; i++) {
    const name = slideNames[i]
    const xml = entries.get(name)?.toString('utf8') || ''
    const relsName = name.replace('ppt/slides/', 'ppt/slides/_rels/') + '.rels'
    const relsXml = entries.get(relsName)?.toString('utf8') || ''

    const paras = extractParagraphTexts(xml)
    const isCover = i === 0
    const isReferences =
      i === slideNames.length - 1 &&
      paras.some((p) => /^(?:references|works cited|bibliography|sources)$/i.test(p))

    const hasImage = /<p:pic\b/.test(xml) || /relationships\/image/.test(relsXml)
    const hasNativeChart = /<c:chart\b/.test(xml) || /relationships\/chart/.test(relsXml)
    // Also detect Keynote-safe vector shape charts (numeric axis ticks like "0", "2,000", "4,000" + multiple bar shapes)
    const numericTicks = paras.filter((p) => /^\d{1,3}(?:,\d{3})*$/.test(p)).length
    const hasVectorChart = !hasNativeChart && numericTicks >= 4 && (xml.match(/<a:prstGeom prst="(?:roundRect|rect)"/g)?.length ?? 0) >= 6
    if (hasVectorChart) chartFiles += 1
    const hasChart = hasNativeChart || hasVectorChart
    const hasTable = /<a:tbl\b/.test(xml)

    const hasHairlineExhibit =
      (xml.match(/<a:prstGeom prst="rect"/g)?.length ?? 0) >= 2 && !/<a:ln\b[^>]*w="12700"/.test(xml)
    if (hasImage || hasChart || hasTable || hasHairlineExhibit) slidesWithMediaOrChart += 1
    if (isCover || isReferences) continue

    contentSlideCount += 1
    const shapeBlocks = xml.match(/<p:sp\b[\s\S]*?<\/p:sp>/g) ?? []
    const shapeCount = shapeBlocks.length
    // Count heavy bordered box-grid cards (visible border >= 1pt on >= 1.5"×0.8" rectangles).
    // Borderless soft tonal cards (w="0" or noFill) are modern Keynote surfaces, NOT AI box-grid slop.
    let borderedBoxes = 0
    for (const sp of shapeBlocks) {
      if (!/<a:prstGeom prst="(?:roundRect|rect)"/.test(sp)) continue
      const ext = sp.match(/<a:ext\s+cx="(\d+)"\s+cy="(\d+)"/)
      if (!ext) continue
      const cx = Number(ext[1])
      const cy = Number(ext[2])
      const isCardSized = cx >= 1_371_600 && cy >= 731_520 && cy < 6_580_000
      const lnW = Number(sp.match(/<a:ln\b[^>]*w="(\d+)"/)?.[1] || 0)
      const hasBorder = lnW >= 12700 && !/<a:ln\b[^>]*>[\s\S]{0,120}<a:noFill/.test(sp)
      if (isCardSized && hasBorder) borderedBoxes += 1
    }
    totalShapes += shapeCount
    totalBorderedBoxes += borderedBoxes

    // Distinguish structured numbered section eyebrows ("1 · TARGET AUDIENCE") from generic corporate ALL-CAPS kickers
    let headline = ''
    for (const p of paras) {
      if (p.length <= 4 && /^\d+$/.test(p)) continue
      if (!headline && /^\d+\s*[·•-]\s*\S/.test(p) && p.length <= 54) {
        // Clean numbered section eyebrow — intentional signposting, not a corporate kicker
        continue
      }
      if (
        !headline &&
        p.length >= 6 &&
        p.length <= 48 &&
        p === p.toUpperCase() &&
        /[A-Z]{4,}/.test(p) &&
        !/^\d/.test(p)
      ) {
        allCapsKickerCount += 1
        continue
      }
      if (!headline && p.length >= 5) {
        headline = p
        break
      }
    }

    if (headline) {
      slideHeadlines.push(headline)
      headlineWordsSum += wordTokens(headline).length
      if (COLON_HEADLINE_RE.test(headline)) colonHeadlineCount += 1
    }

    const slideWords = paras.reduce((acc, p) => acc + wordTokens(p).length, 0)
    totalContentWords += slideWords
    allBodyTexts.push(paras.join(' '))

    // Build structural layout signature to measure true visual geometry variety
    const sig = [
      hasImage ? 'img' : '',
      hasChart ? 'chart' : '',
      hasTable ? 'tbl' : '',
      borderedBoxes >= 3 ? 'boxgrid' : borderedBoxes >= 1 ? 'boxed' : 'open',
      slideWords < 35 ? 'minimal' : slideWords > 95 ? 'dense' : 'balanced'
    ]
      .filter(Boolean)
      .join('+')
    layoutSignatures.add(sig)
  }

  const denom = Math.max(1, contentSlideCount)
  const visualMediaDensityPct = Math.round(
    (slidesWithMediaOrChart / Math.max(1, slideNames.length)) * 100
  )
  const avgShapesPerContentSlide = Number((totalShapes / denom).toFixed(1))
  const avgBorderedBoxesPerSlide = Number((totalBorderedBoxes / denom).toFixed(2))
  const colonHeadlinePct = Math.round((colonHeadlineCount / denom) * 100)
  const avgHeadlineWords = Number((headlineWordsSum / Math.max(1, slideHeadlines.length)).toFixed(1))
  const avgWordsPerContentSlide = Math.round(totalContentWords / denom)

  // Visual Craft Score (0–100): rewards real media/icons/charts, layout variety, structured visual hierarchy, and scannable density
  let visualCraftScore = 38
  visualCraftScore += Math.min(30, Math.round(visualMediaDensityPct * 0.42)) // up to +30 for visual/icon/chart coverage
  visualCraftScore += Math.min(18, layoutSignatures.size * 4.5) // up to +18 for 4+ distinct layout geometries
  if (avgShapesPerContentSlide >= 10 && avgShapesPerContentSlide <= 32) visualCraftScore += 8 // rich visual hierarchy (not bare text)
  if (avgBorderedBoxesPerSlide <= 1.0) visualCraftScore += 8
  else if (avgBorderedBoxesPerSlide >= 3.5) visualCraftScore -= Math.min(16, Math.round((avgBorderedBoxesPerSlide - 2.5) * 6))
  if (avgWordsPerContentSlide >= 25 && avgWordsPerContentSlide <= 115) visualCraftScore += 6
  else if (avgWordsPerContentSlide > 140) visualCraftScore -= 10
  visualCraftScore = Math.max(10, Math.min(100, Math.round(visualCraftScore)))

  // Anti-Slop Score (0–100): penalizes colon headlines, corporate kickers, heavy box-grid walls, and prose clichés
  const proseLint = lintAcademicProse(allBodyTexts.join('\n\n'))
  let antiSlopScore = 96
  antiSlopScore -= Math.round(colonHeadlinePct * 0.35)
  antiSlopScore -= Math.min(20, Math.round((allCapsKickerCount / denom) * 20))
  if (avgBorderedBoxesPerSlide >= 2.5) {
    antiSlopScore -= Math.min(16, Math.round((avgBorderedBoxesPerSlide - 2.0) * 6))
  }
  antiSlopScore -= Math.min(18, proseLint.clichesFound.length * 6)
  if (avgHeadlineWords > 10) antiSlopScore -= Math.min(12, Math.round((avgHeadlineWords - 10) * 3))
  antiSlopScore = Math.max(10, Math.min(100, antiSlopScore))

  const grounding = auditBodyGrounding({
    bodyText: allBodyTexts.join('\n'),
    courseMaterials: opts?.courseMaterials,
    courseSources: opts?.courseSources
  })

  const compositeScore = Math.round(
    visualCraftScore * 0.40 + antiSlopScore * 0.35 + grounding.score * 0.25
  )

  return {
    slideCount: slideNames.length,
    contentSlideCount,
    visualMediaFiles,
    chartFiles,
    slidesWithMediaOrChart,
    visualMediaDensityPct,
    avgShapesPerContentSlide,
    avgBorderedBoxesPerSlide,
    colonHeadlinePct,
    allCapsKickerCount,
    avgHeadlineWords,
    avgWordsPerContentSlide,
    layoutSignatureCount: layoutSignatures.size,
    visualCraftScore,
    antiSlopScore,
    groundingScore: grounding.score,
    compositeScore,
    slideHeadlines
  }
}

/**
 * Measures how genuinely independent two outputs are when Student A and Student B run the
 * exact same assignment (0–100%; >= 70% indicates distinct structure, framing, and phrasing).
 */
export function measureCrossStudentIndependence(
  studentA: { text: string; headings?: string[]; structureTags?: string[] },
  studentB: { text: string; headings?: string[]; structureTags?: string[] }
): CrossStudentIndependenceReport {
  const lexicalDivergencePct = jaccardDistancePct(
    ngrams(wordTokens(studentA.text), 3),
    ngrams(wordTokens(studentB.text), 3)
  )

  const headA = new Set((studentA.headings ?? []).flatMap((h) => wordTokens(h).filter((w) => w.length >= 4)))
  const headB = new Set((studentB.headings ?? []).flatMap((h) => wordTokens(h).filter((w) => w.length >= 4)))
  const headlineDivergencePct =
    headA.size > 0 || headB.size > 0 ? jaccardDistancePct(headA, headB) : lexicalDivergencePct

  const structA = new Set((studentA.structureTags ?? []).map((t) => t.toLowerCase()))
  const structB = new Set((studentB.structureTags ?? []).map((t) => t.toLowerCase()))
  const structuralDivergencePct =
    structA.size > 0 || structB.size > 0 ? jaccardDistancePct(structA, structB) : headlineDivergencePct

  const independenceScore = Math.round(
    lexicalDivergencePct * 0.45 + headlineDivergencePct * 0.30 + structuralDivergencePct * 0.25
  )

  return {
    lexicalDivergencePct,
    headlineDivergencePct,
    structuralDivergencePct,
    independenceScore
  }
}
