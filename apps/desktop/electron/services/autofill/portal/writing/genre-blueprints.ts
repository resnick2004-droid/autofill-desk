/**
 * Discipline-Specific Academic Genre Blueprints (0 LLM tokens).
 *
 * Stops every university paper from defaulting to the same generic 5-paragraph essay skeleton.
 * Selects an authentic structure, opening move, and prose discipline tailored to the course &
 * assignment prompt (Econ Policy Memo, Humanities Primary-Source Essay, STEM/Psych IMRaD Report,
 * Case Study Brief, Seminar Reflection, or Research Synthesis).
 */

export type GenreBlueprintId =
  | 'econ-policy-memo'
  | 'humanities-essay'
  | 'stem-empirical-report'
  | 'case-study-brief'
  | 'seminar-reflection'
  | 'research-synthesis'

export interface GenreBlueprint {
  id: GenreBlueprintId
  label: string
  sectionPlan: string[]
  openingMove: string
  closingMove: string
  craftRules: string[]
}

const BLUEPRINTS: Record<GenreBlueprintId, GenreBlueprint> = {
  'econ-policy-memo': {
    id: 'econ-policy-memo',
    label: 'Policy / Economics Executive Memo',
    sectionPlan: [
      'Executive Summary (bottom-line recommendation up front)',
      'Problem Diagnosis & Baseline Metrics',
      'Policy / Strategic Options & Trade-Off Analysis',
      'Quantitative Impact & Distributional Effects',
      'Implementation Plan & Risk Mitigation'
    ],
    openingMove: 'Lead with the core decision or recommendation in the very first paragraph (BLUF — bottom line up front), backed by a specific baseline number.',
    closingMove: 'Close with a concrete decision rule or measurable 6–12 month milestone, not a generic restatement.',
    craftRules: [
      'Quantify trade-offs explicitly (marginal cost vs. benefit, elasticity, opportunity cost, or budget constraint).',
      'Keep paragraphs tight (3–5 sentences) with crisp topic claims rather than long literary transitions.',
      'Acknowledge the strongest counter-argument or unintended market distortion directly.'
    ]
  },
  'humanities-essay': {
    id: 'humanities-essay',
    label: 'Humanities Primary-Source Analytical Essay',
    sectionPlan: [
      'Opening Hook & Arguable Interpretive Thesis',
      'Historical / Theoretical Framing',
      'Close Reading & Textual Evidence I',
      'Close Reading & Textual Evidence II',
      'Counter-Interpretation & Nuanced Rebuttal',
      'Broader Stakes & Conclusion'
    ],
    openingMove: 'Open directly inside the text, historical tension, or specific debate — never with broad sweeping statements like "Throughout history..." or "Since the dawn of time...".',
    closingMove: 'Widen the analytical stakes of the thesis rather than mechanically summarizing earlier paragraphs.',
    craftRules: [
      'Anchor every interpretive claim in a concrete textual moment, author argument, or primary-source detail from the course readings.',
      'Use literary/analytical present tense when interpreting a text ("Author X argues...", "The scene reframes...").',
      'Avoid bullet lists inside prose paragraphs; develop arguments through cohesive, varied analytical prose.'
    ]
  },
  'stem-empirical-report': {
    id: 'stem-empirical-report',
    label: 'STEM / Empirical Lab Report (IMRaD)',
    sectionPlan: [
      'Abstract / Objective',
      'Introduction & Hypothesis',
      'Methodology / Experimental Design',
      'Results & Quantitative Findings',
      'Discussion, Error Analysis & Limitations'
    ],
    openingMove: 'State the specific scientific question, mechanism, and testable hypothesis clearly in the opening section.',
    closingMove: 'Conclude by connecting observed results back to the hypothesis, identifying dominant sources of experimental or sampling error, and naming one concrete next test.',
    craftRules: [
      'Report units, sample sizes, uncertainty, or test statistics cleanly alongside every quantitative claim.',
      'Separate objective observations (Results) from interpretation and mechanism (Discussion).',
      'Use precise, concise technical prose — zero decorative adjectives or filler transitions.'
    ]
  },
  'case-study-brief': {
    id: 'case-study-brief',
    label: 'Applied Case Study / Brief',
    sectionPlan: [
      'Case Context & Core Dilemma',
      'Key Stakeholders & Constraints',
      'Framework-Driven Analysis',
      'Evaluation of Alternatives',
      'Recommended Action & Contingency'
    ],
    openingMove: 'Frame the exact decision-maker, timeline, and high-stakes tension of the case within the first 3 sentences.',
    closingMove: 'Commit to one actionable recommendation with a clear prioritization sequence and fallback trigger.',
    craftRules: [
      'Apply the specific course frameworks explicitly to the case facts rather than describing theory in the abstract.',
      'Ground every recommendation in the constraints actually present in the case (budget, legal limits, clinical safety, organizational capacity).'
    ]
  },
  'seminar-reflection': {
    id: 'seminar-reflection',
    label: 'Seminar Critical Reflection / Reading Response',
    sectionPlan: [
      'Central Tension or Claim From the Readings',
      'Synthesis Across Course Texts',
      'Critical Interrogation / Where the Argument Strains',
      'Application or Open Question for Discussion'
    ],
    openingMove: 'Jump straight into a specific idea, claim, or contradiction from the assigned reading that genuinely warrants scrutiny.',
    closingMove: 'End with a sharp, specific question or concrete implication that advances seminar conversation.',
    craftRules: [
      'Write in an engaged, thoughtful collegiate voice — neither stiffly bureaucratic nor overly casual.',
      'Put at least two specific course ideas or readings in conversation rather than summarizing one source passively.'
    ]
  },
  'research-synthesis': {
    id: 'research-synthesis',
    label: 'Academic Research Paper & Synthesis',
    sectionPlan: [
      'Introduction, Research Question & Thesis',
      'Background & Scholarly Context',
      'Evidence & Thematic Analysis I',
      'Evidence & Thematic Analysis II',
      'Counter-Evidence & Limitations',
      'Conclusion & Implications'
    ],
    openingMove: 'Establish a concrete empirical or scholarly puzzle and state a clear, falsifiable thesis by the end of the introduction.',
    closingMove: 'Synthesize what the evidence establishes as a whole and specify one real implication or unanswered question.',
    craftRules: [
      'Organize body sections around analytical claims and themes, not one-source-per-paragraph book reports.',
      'Weave concrete evidence and citations naturally into claims and evaluate source limitations candidly.'
    ]
  }
}

export function selectGenreBlueprint(
  courseName: string,
  title: string,
  instructions: string,
  kind?: string
): GenreBlueprint {
  const hay = `${courseName} ${title} ${instructions.slice(0, 1500)}`.toLowerCase()

  if (/\b(policy\s+memo|policy\s+brief|executive\s+memo|memo\b|briefing\s+note|cost-benefit|macroecon|microecon|econometrics|fiscal|monetary|market\s+analysis)\b/.test(hay)) {
    return BLUEPRINTS['econ-policy-memo']
  }
  if (/\b(lab\s+report|experiment|hypothesis|methodology|empirical|imrad|chemistry|physics|biology|neuroscience|biochem|engineering|statistical\s+analysis|regression\s+analysis)\b/.test(hay)) {
    return BLUEPRINTS['stem-empirical-report']
  }
  if (/\b(case\s+study|case\s+brief|legal\s+brief|irac|clinical\s+case|patient\s+case|diagnostic|hbr\s+case|management\s+case|business\s+case)\b/.test(hay)) {
    return BLUEPRINTS['case-study-brief']
  }
  if (
    kind === 'video-script' ||
    /\b(reflection\s+paper|reading\s+response|reaction\s+paper|journal\s+entry|personal\s+reflection|seminar\s+response|weekly\s+response)\b/.test(hay)
  ) {
    return BLUEPRINTS['seminar-reflection']
  }
  if (/\b(close\s+reading|literary|literature|novel|poem|poetry|philosophy|ethics|history|historiography|art\s+history|film\s+analysis|rhetorical\s+analysis|primary\s+source|english\s+\d|hist\s*\d|phil\s*\d|engl\s*\d)\b/.test(hay)) {
    return BLUEPRINTS['humanities-essay']
  }
  return BLUEPRINTS['research-synthesis']
}

export function formatGenreBlueprintBlock(bp: GenreBlueprint): string {
  return [
    `<genre_blueprint id="${bp.id}" name="${bp.label}">`,
    'NOTE: If the assignment instructions or rubric specify exact required headings/sections, follow the rubric headings first and apply these genre craft principles within them.',
    `DEFAULT SECTION ARC: ${bp.sectionPlan.join(' -> ')}`,
    `OPENING MOVE: ${bp.openingMove}`,
    `CLOSING MOVE: ${bp.closingMove}`,
    'GENRE CRAFT RULES:',
    ...bp.craftRules.map((r) => `- ${r}`),
    '</genre_blueprint>'
  ].join('\n')
}
