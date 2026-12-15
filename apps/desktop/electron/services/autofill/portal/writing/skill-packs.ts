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
      'HUMAN-DESIGNED PRESENTATION PRINCIPLES (zero "AI template" look):',
      `- PACING & STRUCTURE: ${paceLine} Cover and References slides are rendered automatically. Do NOT force a numbered "1-2-3-4 Roadmap" slide unless the deck truly needs an agenda — most strong human talks jump straight into the story.`,
      '- BREAK UNIFORMITY: Vary weight and structure from slide to slide — follow a high-impact single-claim or stat slide with a clean chart, a real comparison table, a mechanism flow, or a photograph. Never repeat the same layout twice in a row.',
      '- NATURAL LANGUAGE (NO AI SLIDE SPEAK): Write plain, concrete headlines (no "A, B, and C" triads, no "Topic: Subtitle" colons, no "cuts both ways" clichés). Keep slide text concise and varied rather than 4 identical-length parallel bullets.',
      '- CHOOSE THE RIGHT COMMUNICATION MOVE ("layout"):',
      '  · "chart-split": real quantitative numbers from <course_materials> (put clean numeric 2D array in "tableRows" so a crisp publication chart renders)',
      '  · "metrics": 1–3 verified standout figures in "metrics" { value, label, detail } paired with concise implications',
      '  · "comparison": side-by-side framework or option comparison (use "steps" { stepTitle, detail } — renders as a clean publication matrix or editorial contrast, not generic boxes)',
      '  · "timeline": chronological events/evolution over time (use "steps" where stepTitle = date/era and detail = concrete event + source)',
      '  · "diagram": 3–4 step causal / mechanism chain (use "steps" { stepTitle, detail } — renders as a hand-drawn whiteboard diagram or minimal flow rail)',
      '  · "two-column": balanced contrast (fill "leftHeading", "rightHeading", "bullets", "rightColumn")',
      '  · "photo-split": ONLY when a concrete real-world place/subject benefits from a real photograph — set "imageQuery" to 2–4 concrete photographable nouns',
      '  · "statement": bold thesis / overall verdict pull-quote in "callout" with 2–3 tight supporting points in "bullets"',
      '  · "roadmap": optional concise overview ONLY for long 12+ slide presentations',
      '  · "bullets": open editorial takeaways (2–4 crisp non-parallel points, zero filler)',
      '- SPOKEN SCRIPT ("speakerNotes"): Write the way an articulate student actually speaks aloud — varied sentence lengths, natural transitions, zero "First… Second… Third…" robot cadence.',
      '</craft_skill_pack>'
    ].join('\n')
  }

  if (kind === 'paper') {
    return [
      '<craft_skill_pack kind="paper">',
      'HUMAN ACADEMIC WRITING PRINCIPLES:',
      '- Open with a clear, specific thesis anchored directly in the prompt and course frameworks — zero generic throat-clearing.',
      '- Vary section and paragraph architecture naturally: mix sharp analytical claims, concrete course evidence, and inline counterarguments instead of repeating "Topic sentence → Evidence → Furthermore → In conclusion" blocks.',
      '- Break AI grammar habits: avoid repetitive "A, B, and C" triads, mechanical "First / Second / Third" enumeration, "not just X, but Y", and "this underscores" phrasing. Vary sentence length sharply.',
      '- Cite only real sources present in <course_materials> or verified research records; never fabricate statistics or page numbers.',
      '</craft_skill_pack>'
    ].join('\n')
  }

  if (kind === 'video-script') {
    return [
      '<craft_skill_pack kind="video-script">',
      'SPOKEN PRESENTATION SCRIPT PRINCIPLES:',
      '- Write for the ear, not the page: natural spoken rhythm, organic transitions between ideas (never robotic "First… Second… Finally…"), and concrete examples from <course_materials>.',
      '- Match the stated recording duration naturally (~140 spoken words per minute) and cover every prompt requirement explicitly.',
      '</craft_skill_pack>'
    ].join('\n')
  }

  if (kind === 'study-guide') {
    return [
      '<craft_skill_pack kind="study-guide">',
      'EXAM STUDY GUIDE PRINCIPLES:',
      '- Organize by high-yield testable concepts, mechanisms, formulas, and worked examples directly from <course_materials> — skip generic introductory fluff.',
      '- Highlight common exam traps, contrast easily confused models directly, and include concise self-test cues.',
      '</craft_skill_pack>'
    ].join('\n')
  }

  return [
    '<craft_skill_pack kind="discussion">',
    'NATURAL DISCUSSION WRITING PRINCIPLES:',
    '- Jump straight into a substantive point grounded in specific concepts or readings from <course_materials>.',
    '- Sound like an engaged student writing directly in class — uneven natural sentence lengths, plain verbs, zero bullet lists or "First / Second / Third" scaffolding unless requested.',
    '</craft_skill_pack>'
  ].join('\n')
}

