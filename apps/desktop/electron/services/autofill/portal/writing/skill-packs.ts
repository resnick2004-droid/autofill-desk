/**
 * Lean Bundled Task Skill Packs & Dynamic Presentation Pacing (`portal/writing/skill-packs.ts`).
 *
 * Replaces brittle micro-rule checklists with compact, taste-focused craft playbooks bundled
 * offline inside the app. Focuses on the 4 universal invariants (100% rubric coverage, deep
 * course grounding, zero invented stats/citations, authentic student voice) while letting the
 * model choose natural pacing, slide count, and visual structures matched to the assignment.
 */
import type { PortalDeliverableKind } from '@copilot/shared'
import type { StatedFormat } from '../deliver/stated-format'

export interface PresentationPacingPlan {
  minSlides: number
  maxSlides: number
  wordsPerSlideMin: number
  wordsPerSlideMax: number
  targetTalkMinutes?: string
  summaryLine: string
}

/**
 * Computes natural slide count and spoken-script pacing from the assignment's stated duration,
 * stated slide count, or rubric requirement count — instead of hardcoding "7–9 slides".
 */
export function computePresentationPacing(params: {
  statedFormat?: StatedFormat | null
  requirementCount?: number
  pageText?: string
}): PresentationPacingPlan {
  const sf = params.statedFormat
  const reqCount = Math.max(0, params.requirementCount ?? 0)

  // 1. Explicit slide count stated in rubric always wins
  if (sf?.slides && (sf.slides.min || sf.slides.max)) {
    const min = Math.max(4, sf.slides.min ?? sf.slides.max ?? 8)
    const max = Math.max(min, sf.slides.max ?? sf.slides.min ?? min + 2)
    return {
      minSlides: min,
      maxSlides: max,
      wordsPerSlideMin: 100,
      wordsPerSlideMax: 140,
      summaryLine: `Match the rubric's stated slide count (${min === max ? `${min} slides` : `${min}–${max} slides`}), with ~100–140 natural spoken words per slide.`
    }
  }

  // 2. Stated talk duration (from statedFormat.minutes or plain text like "10–15 minute presentation")
  let minMins = sf?.minutes?.min
  let maxMins = sf?.minutes?.max
  if (!minMins && !maxMins && params.pageText) {
    const m = params.pageText.match(/\b(\d{1,2})\s*(?:[-–—]|to)\s*(\d{1,2})\s*(?:min(?:ute)?s?)\b/i)
    if (m) {
      minMins = Number(m[1])
      maxMins = Number(m[2])
    } else {
      const single = params.pageText.match(/\b(\d{1,2})\s*(?:min(?:ute)?s?)\s+(?:presentation|talk|speech|recording|video)\b/i)
      if (single) {
        minMins = Number(single[1])
        maxMins = Number(single[1])
      }
    }
  }

  if (minMins && minMins >= 2 && minMins <= 45) {
    const hi = maxMins && maxMins >= minMins ? Math.min(45, maxMins) : minMins
    const mid = (minMins + hi) / 2
    // ~1.15–1.35 content slides per minute keeps every slide focused on 1 clean idea (10–15 min -> 12–17 content slides)
    const minSlides = Math.max(5, Math.min(18, Math.round(mid * 0.95)))
    const maxSlides = Math.max(minSlides + 2, Math.min(20, Math.round(mid * 1.35)))
    const targetWords = Math.round(mid * 145)
    const perSlide = Math.max(85, Math.min(145, Math.round(targetWords / ((minSlides + maxSlides) / 2))))
    const label = minMins === hi ? `${minMins}-minute` : `${minMins}–${hi}-minute`
    return {
      minSlides,
      maxSlides,
      wordsPerSlideMin: Math.max(80, perSlide - 20),
      wordsPerSlideMax: Math.min(160, perSlide + 20),
      targetTalkMinutes: label,
      summaryLine: `Pace for a ${label} talk (~${targetWords} total spoken words across ${minSlides}–${maxSlides} focused content slides, ~${Math.max(80, perSlide - 20)}–${Math.min(160, perSlide + 20)} spoken words per slide — 1 clear idea per slide, never cramming multiple rubric questions onto one slide).`
    }
  }

  // 3. Scale cleanly with requirement count when no explicit time/slide count is given
  if (reqCount >= 12) {
    return {
      minSlides: 11,
      maxSlides: 16,
      wordsPerSlideMin: 100,
      wordsPerSlideMax: 140,
      summaryLine: `This assignment has ${reqCount} rubric items — give each topic breathing room with 11–16 focused content slides (1 clear idea per slide) and ~100–140 natural spoken words per slide.`
    }
  }
  if (reqCount >= 7) {
    return {
      minSlides: 8,
      maxSlides: 12,
      wordsPerSlideMin: 100,
      wordsPerSlideMax: 140,
      summaryLine: 'Aim for 8–12 focused content slides (1 clear idea per slide) with ~100–140 natural spoken words per slide.'
    }
  }

  return {
    minSlides: 7,
    maxSlides: 10,
    wordsPerSlideMin: 100,
    wordsPerSlideMax: 140,
    summaryLine: 'Aim for 7–10 focused content slides (1 clear idea per slide) with ~100–140 natural spoken words per slide.'
  }
}

/**
 * Returns a compact, domain-universal craft Skill Pack for the requested task kind.
 * Guides taste, visual structure, and academic rigor without over-constraining strong models.
 */
export function buildTaskSkillPack(params: {
  kind: PortalDeliverableKind | 'discussion'
  pacing?: PresentationPacingPlan
}): string {
  const { kind, pacing } = params

  if (kind === 'presentation' || kind === 'mixed' || kind === 'project') {
    const paceLine =
      pacing?.summaryLine ||
      'Choose a natural slide count (8–16 focused content slides) that gives each rubric section its own clean breathing room.'
    return [
      '<craft_skill_pack kind="presentation">',
      'DESIGN & STORYTELLING PRINCIPLES (executive Keynote / publication quality):',
      `- PACING & STRUCTURE: ${paceLine} Cover and References slides are rendered automatically — start with a concise "roadmap" slide when the deck has 10+ slides, and end with a crisp takeaway/verdict slide.`,
      '- ONE IDEA PER SLIDE: Each slide makes one clear point. Give every slide a short contextual "sectionLabel" (e.g., "1 · Market Structure", "3 · Macro Conditions") plus a crisp claim-driven headline. Never cram two separate rubric questions onto one slide.',
      '- CHOOSE THE RIGHT VISUAL FORM FOR EACH SLIDE ("layout"):',
      '  · "roadmap": numbered 3–5 part agenda overview (use "steps" { stepTitle, detail })',
      '  · "timeline": chronological events/evolution over time (use "steps" where stepTitle = date/era and detail = concrete event + source)',
      '  · "comparison": side-by-side 3–4 framework/model comparison (use "steps" where stepTitle = option/model and detail = key trait + where our case fits)',
      '  · "chart-split": real quantitative numbers from <course_materials> (put clean numeric 2D array in "tableRows" so a Keynote-safe vector chart renders automatically)',
      '  · "metrics": 2–3 verified big-stat callouts with real sources in "metrics" { value, label, detail }',
      '  · "diagram": 3–4 step causal / mechanism chain (use "steps" { stepTitle, detail })',
      '  · "two-column": balanced contrast (e.g., pros vs. cons, threats vs. opportunities — fill "leftHeading", "rightHeading", "bullets", "rightColumn")',
      '  · "photo-split": ONLY when a concrete real-world place/subject genuinely benefits from a photograph — set "imageQuery" to 2–4 concrete photographable nouns (never abstract words)',
      '  · "statement": bold thesis / overall verdict pull-quote in "callout" with 2–3 supporting points in "bullets"',
      '  · "bullets": clean structured points paired with domain icons (omit unnecessary filler)',
      '- VECTOR ICONS ("icon"): Optionally name a clean icon for each slide ("compass", "waves", "target", "users", "chart", "trend-up", "trend-down", "dollar", "globe", "leaf", "shield", "clock", "layers", "check", "alert", "book", "building", "spark", "map-pin", "scale", "briefcase", "lightbulb", "flag").',
      '- SPOKEN SCRIPT ("speakerNotes"): Write natural, conversational student delivery — like a thoughtful student actually presenting in class, not reading a stiff press release.',
      '</craft_skill_pack>'
    ].join('\n')
  }

  if (kind === 'paper') {
    return [
      '<craft_skill_pack kind="paper">',
      'ACADEMIC WRITING PRINCIPLES:',
      '- Open with a clear, specific thesis anchored directly in the prompt and course frameworks — zero generic throat-clearing.',
      '- Organize sections around the actual analytical progression required by the rubric (each paragraph makes one focused claim backed by named course evidence and step-by-step reasoning).',
      '- Write in natural, clear collegiate prose matching <writing_voice>; avoid formulaic AI transitions and empty filler.',
      '- Cite only real sources present in <course_materials> or verified research records; never fabricate statistics or page numbers.',
      '</craft_skill_pack>'
    ].join('\n')
  }

  if (kind === 'video-script') {
    return [
      '<craft_skill_pack kind="video-script">',
      'SPOKEN PRESENTATION SCRIPT PRINCIPLES:',
      '- Write for the ear, not the page: natural spoken rhythm, clear signposting between points, and concrete examples from <course_materials>.',
      '- Match the stated recording duration naturally (~140 spoken words per minute) and cover every prompt requirement explicitly.',
      '</craft_skill_pack>'
    ].join('\n')
  }

  if (kind === 'study-guide') {
    return [
      '<craft_skill_pack kind="study-guide">',
      'EXAM STUDY GUIDE PRINCIPLES:',
      '- Organize by high-yield testable concepts, definitions, mechanisms, formulas, and worked examples directly from <course_materials>.',
      '- Highlight common exam traps, compare easily confused models side by side, and include concise self-test cues.',
      '</craft_skill_pack>'
    ].join('\n')
  }

  return [
    '<craft_skill_pack kind="discussion">',
    'NATURAL DISCUSSION WRITING PRINCIPLES:',
    '- Jump straight into a substantive point grounded in specific concepts or readings from <course_materials>.',
    '- Sound like an engaged student contributing thoughtfully to class — direct, clear, natural prose without bullet lists unless requested.',
    '</craft_skill_pack>'
  ].join('\n')
}

