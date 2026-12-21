import { Type, type Schema } from '@google/genai'
import { decodeEntitiesDeep } from './text-entities'
import { DeliverableMetricCard, DeliverableProcessStep, DeliverableSectionSpec, DeliverableSlideLayout, DeliverableSlideSpec } from './deliverable-types'

export const SLIDE_ITEM_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    kicker: { type: Type.STRING },
    heading: { type: Type.STRING },
    layout: { type: Type.STRING },
    bullets: { type: Type.ARRAY, items: { type: Type.STRING } },
    callout: { type: Type.STRING },
    leftHeading: { type: Type.STRING },
    rightHeading: { type: Type.STRING },
    calloutHeading: { type: Type.STRING },
    rightColumn: { type: Type.ARRAY, items: { type: Type.STRING } },
    tableRows: {
      type: Type.ARRAY,
      items: { type: Type.ARRAY, items: { type: Type.STRING } }
    },
    metrics: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          value: { type: Type.STRING },
          label: { type: Type.STRING },
          detail: { type: Type.STRING }
        },
        required: ['value', 'label']
      }
    },
    steps: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          stepTitle: { type: Type.STRING },
          detail: { type: Type.STRING }
        },
        required: ['stepTitle', 'detail']
      }
    },
    imageQuery: { type: Type.STRING },
    sectionLabel: { type: Type.STRING },
    icon: { type: Type.STRING },
    speakerNotes: { type: Type.STRING }
  },
  required: ['heading', 'bullets', 'speakerNotes']
}

export const SECTION_ITEM_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    heading: { type: Type.STRING },
    paragraphs: { type: Type.ARRAY, items: { type: Type.STRING } }
  },
  required: ['heading', 'paragraphs']
}

export const DELIVERABLE_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    title: { type: Type.STRING },
    subtitle: { type: Type.STRING },
    slides: { type: Type.ARRAY, items: SLIDE_ITEM_SCHEMA },
    sections: { type: Type.ARRAY, items: SECTION_ITEM_SCHEMA },
    citations: { type: Type.ARRAY, items: { type: Type.STRING } },
    humanStepsRemaining: { type: Type.ARRAY, items: { type: Type.STRING } }
  },
  required: ['title', 'subtitle', 'slides', 'sections', 'citations', 'humanStepsRemaining']
}

export const PRESENTATION_STAGE_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    title: { type: Type.STRING },
    subtitle: { type: Type.STRING },
    slides: { type: Type.ARRAY, items: SLIDE_ITEM_SCHEMA },
    citations: { type: Type.ARRAY, items: { type: Type.STRING } },
    humanStepsRemaining: { type: Type.ARRAY, items: { type: Type.STRING } }
  },
  required: ['title', 'subtitle', 'slides', 'citations', 'humanStepsRemaining']
}

export const PAPER_STAGE_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    title: { type: Type.STRING },
    subtitle: { type: Type.STRING },
    sections: { type: Type.ARRAY, items: SECTION_ITEM_SCHEMA },
    citations: { type: Type.ARRAY, items: { type: Type.STRING } }
  },
  required: ['title', 'subtitle', 'sections', 'citations']
}

export function normalizeSlideLayout(raw: unknown): DeliverableSlideLayout {
  const val = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
  if (
    val === 'two-column' ||
    val === 'callout' ||
    val === 'table' ||
    val === 'metrics' ||
    val === 'process' ||
    val === 'photo-split' ||
    val === 'chart-split' ||
    val === 'diagram' ||
    val === 'statement' ||
    val === 'roadmap' ||
    val === 'timeline' ||
    val === 'comparison'
  ) {
    return val
  }
  return 'bullets'
}

export function normalizeMetricCards(raw: unknown): DeliverableMetricCard[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const cards = raw
    .map((m) => {
      if (!m || typeof m !== 'object') return null
      const r = m as Record<string, unknown>
      const value = typeof r.value === 'string' ? r.value.trim() : String(r.value ?? '').trim()
      const label = typeof r.label === 'string' ? r.label.trim() : ''
      if (!value || !label) return null
      const detail = typeof r.detail === 'string' && r.detail.trim() ? r.detail.trim() : undefined
      return { value, label, ...(detail ? { detail } : {}) } as DeliverableMetricCard
    })
    .filter((m): m is DeliverableMetricCard => Boolean(m))
    .slice(0, 3)
  return cards.length > 0 ? cards : undefined
}

export function normalizeProcessSteps(raw: unknown): DeliverableProcessStep[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const steps = raw
    .map((st) => {
      if (!st || typeof st !== 'object') return null
      const r = st as Record<string, unknown>
      const stepTitle = typeof r.stepTitle === 'string' ? r.stepTitle.trim() : ''
      const detail = typeof r.detail === 'string' ? r.detail.trim() : ''
      if (!stepTitle) return null
      return { stepTitle, detail } as DeliverableProcessStep
    })
    .filter((s): s is DeliverableProcessStep => Boolean(s))
    .slice(0, 6)
  return steps.length >= 2 ? steps : undefined
}

export function normalizeSlideSpec(raw: unknown): DeliverableSlideSpec | null {
  if (!raw || typeof raw !== 'object') return null
  const r = decodeEntitiesDeep(raw) as Record<string, unknown>
  const heading = typeof r.heading === 'string' ? r.heading.trim() : ''
  if (!heading) return null
  const bullets = Array.isArray(r.bullets)
    ? r.bullets.map((b) => String(b ?? '').trim()).filter(Boolean)
    : []
  const speakerNotes = typeof r.speakerNotes === 'string' ? r.speakerNotes.trim() : ''
  const kicker = typeof r.kicker === 'string' && r.kicker.trim() ? r.kicker.trim() : undefined
  const callout = typeof r.callout === 'string' && r.callout.trim() ? r.callout.trim() : undefined
  const leftHeading =
    typeof r.leftHeading === 'string' && r.leftHeading.trim() ? r.leftHeading.trim() : undefined
  const rightHeading =
    typeof r.rightHeading === 'string' && r.rightHeading.trim()
      ? r.rightHeading.trim()
      : undefined
  const calloutHeading =
    typeof r.calloutHeading === 'string' && r.calloutHeading.trim()
      ? r.calloutHeading.trim()
      : undefined
  const rightColumn = Array.isArray(r.rightColumn)
    ? r.rightColumn.map((c) => String(c ?? '').trim()).filter(Boolean)
    : undefined
  const tableRows = Array.isArray(r.tableRows)
    ? r.tableRows
        .map((row) =>
          Array.isArray(row) ? row.map((cell) => String(cell ?? '').trim()) : []
        )
        .filter((row) => row.some(Boolean))
    : undefined
  const metrics = normalizeMetricCards(r.metrics)
  const steps = normalizeProcessSteps(r.steps)
  const layout = normalizeSlideLayout(r.layout)
  const imageQuery = typeof r.imageQuery === 'string' && r.imageQuery.trim() ? r.imageQuery.trim() : undefined
  const sectionLabel =
    typeof r.sectionLabel === 'string' && r.sectionLabel.trim() ? r.sectionLabel.trim().slice(0, 48) : undefined
  const icon = typeof r.icon === 'string' && r.icon.trim() ? r.icon.trim().toLowerCase() : undefined

  return {
    heading,
    bullets,
    speakerNotes,
    ...(kicker ? { kicker } : {}),
    ...(sectionLabel ? { sectionLabel } : {}),
    ...(icon ? { icon } : {}),
    layout,
    ...(callout ? { callout } : {}),
    ...(leftHeading ? { leftHeading } : {}),
    ...(rightHeading ? { rightHeading } : {}),
    ...(calloutHeading ? { calloutHeading } : {}),
    ...(rightColumn && rightColumn.length > 0 ? { rightColumn } : {}),
    ...(tableRows && tableRows.length >= 2 ? { tableRows } : {}),
    ...(metrics ? { metrics } : {}),
    ...(steps ? { steps } : {}),
    ...(imageQuery ? { imageQuery } : {})
  }
}

export function normalizeSectionSpec(raw: unknown): DeliverableSectionSpec | null {
  if (!raw || typeof raw !== 'object') return null
  const r = decodeEntitiesDeep(raw) as Record<string, unknown>
  const heading = typeof r.heading === 'string' ? r.heading.trim() : ''
  const paragraphs = Array.isArray(r.paragraphs)
    ? r.paragraphs.map((p) => String(p ?? '').trim()).filter(Boolean)
    : []
  if (!heading || paragraphs.length === 0) return null
  return { heading, paragraphs }
}

