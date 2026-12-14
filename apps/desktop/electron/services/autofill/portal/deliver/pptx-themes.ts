/**
 * Domain-specific presentation design systems (`portal/deliver/pptx-themes.ts`).
 *
 * Six distinct visual identities so consecutive assignments and different courses never share one
 * repetitive template. Selected deterministically by discipline/course/title (or explicit override
 * for the upcoming flywheel).
 */

export type DeckThemeId =
  | 'editorial-humanities'
  | 'stem-lab'
  | 'econ-brief'
  | 'dark-keynote'
  | 'minimal-case'
  | 'seminar-warm'

export interface DeckTheme {
  id: DeckThemeId
  name: string
  /** All hex colors are 6-char uppercase without '#' (PptxGenJS convention). */
  coverBg: string
  coverText: string
  coverMuted: string
  slideBg: string
  cardBg: string
  cardBorder: string
  text: string
  muted: string
  accent: string
  accentSoft: string
  secondary: string
  chartPalette: string[]
  headingFont: string
  bodyFont: string
  darkSlideMode: boolean
}

export const DECK_THEMES: Record<DeckThemeId, DeckTheme> = {
  'editorial-humanities': {
    id: 'editorial-humanities',
    name: 'Editorial Humanities',
    coverBg: '1F2421',
    coverText: 'F7F4EE',
    coverMuted: 'C4C8C1',
    slideBg: 'FAF8F5',
    cardBg: 'F1ECE4',
    cardBorder: 'DDD5C7',
    text: '1F2421',
    muted: '5D635E',
    accent: '9A3412',
    accentSoft: 'F6E7E0',
    secondary: '2E5B4F',
    chartPalette: ['9A3412', '2E5B4F', 'B47B2B', '475569', '7C3AED'],
    headingFont: 'Georgia',
    bodyFont: 'Calibri',
    darkSlideMode: false
  },
  'stem-lab': {
    id: 'stem-lab',
    name: 'Clean STEM Lab',
    coverBg: '0B1F3A',
    coverText: 'F8FAFC',
    coverMuted: '94B4D8',
    slideBg: 'FFFFFF',
    cardBg: 'F1F5F9',
    cardBorder: 'CBD5E1',
    text: '0F172A',
    muted: '475569',
    accent: '0284C7',
    accentSoft: 'E0F2FE',
    secondary: '0D9488',
    chartPalette: ['0284C7', '0D9488', '6366F1', 'F59E0B', 'EF4444'],
    headingFont: 'Helvetica Neue',
    bodyFont: 'Helvetica Neue',
    darkSlideMode: false
  },
  'econ-brief': {
    id: 'econ-brief',
    name: 'Financial & Policy Brief',
    coverBg: '112A24',
    coverText: 'F4F7F5',
    coverMuted: '9BC0B6',
    slideBg: 'F8FAF9',
    cardBg: 'EDF3F0',
    cardBorder: 'CFE0D9',
    text: '142620',
    muted: '4B635B',
    accent: '0F766E',
    accentSoft: 'CCFBF1',
    secondary: 'B45309',
    chartPalette: ['0F766E', 'B45309', '1D4ED8', '4D7C0F', '9333EA'],
    headingFont: 'Calibri',
    bodyFont: 'Calibri',
    darkSlideMode: false
  },
  'dark-keynote': {
    id: 'dark-keynote',
    name: 'Dark Keynote',
    coverBg: '0D1117',
    coverText: 'F0F6FC',
    coverMuted: '8B949E',
    slideBg: '121720',
    cardBg: '1B2230',
    cardBorder: '2B3548',
    text: 'E6EDF3',
    muted: '9BA6B2',
    accent: '60A5FA',
    accentSoft: '1E3A5F',
    secondary: '34D399',
    chartPalette: ['60A5FA', '34D399', 'FBBF24', 'F472B6', 'A78BFA'],
    headingFont: 'Helvetica Neue',
    bodyFont: 'Helvetica Neue',
    darkSlideMode: true
  },
  'minimal-case': {
    id: 'minimal-case',
    name: 'Minimalist Case Study',
    coverBg: '18181B',
    coverText: 'FAFAFA',
    coverMuted: 'A1A1AA',
    slideBg: 'FFFFFF',
    cardBg: 'F4F4F5',
    cardBorder: 'E4E4E7',
    text: '18181B',
    muted: '52525B',
    accent: '4F46E5',
    accentSoft: 'EEF2FF',
    secondary: 'E11D48',
    chartPalette: ['4F46E5', 'E11D48', '0891B2', 'D97706', '16A34A'],
    headingFont: 'Calibri',
    bodyFont: 'Calibri',
    darkSlideMode: false
  },
  'seminar-warm': {
    id: 'seminar-warm',
    name: 'Seminar & Social Science',
    coverBg: '2D1E2F',
    coverText: 'FDFBF7',
    coverMuted: 'CBB9CD',
    slideBg: 'FCFBF8',
    cardBg: 'F3EEF4',
    cardBorder: 'DFD3E2',
    text: '261C28',
    muted: '635566',
    accent: '7E22CE',
    accentSoft: 'F3E8FF',
    secondary: 'C2410C',
    chartPalette: ['7E22CE', 'C2410C', '0369A1', '15803D', 'B45309'],
    headingFont: 'Georgia',
    bodyFont: 'Calibri',
    darkSlideMode: false
  }
}

const ALL_THEME_IDS: readonly DeckThemeId[] = [
  'editorial-humanities',
  'stem-lab',
  'econ-brief',
  'dark-keynote',
  'minimal-case',
  'seminar-warm'
]

function stableHash(s: string): number {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

/**
 * Picks a discipline-matched design theme deterministically from course + title, with deterministic
 * variation across assignments so decks look uniquely tailored rather than one-size-fits-all.
 */
export function selectDeckTheme(
  course: string,
  title: string,
  explicit?: DeckThemeId
): DeckTheme {
  if (explicit && DECK_THEMES[explicit]) return DECK_THEMES[explicit]
  const hay = `${course} ${title}`.toLowerCase()
  if (/\b(econ|fin|acct|bus|mkt|mgmt|policy|macro|micro|trade|gdp|market|finance|budget)\b/.test(hay)) {
    return DECK_THEMES['econ-brief']
  }
  if (/\b(cs|comp|phys|chem|bio|math|stat|engr|data|algorithm|neural|genome|lab|climate|medicine)\b/.test(hay)) {
    return stableHash(title) % 3 === 0 ? DECK_THEMES['dark-keynote'] : DECK_THEMES['stem-lab']
  }
  if (/\b(hist|engl|lit|phil|art|rel|classics|hum|ethics|film|music)\b/.test(hay)) {
    return DECK_THEMES['editorial-humanities']
  }
  if (/\b(soc|psyc|anth|wgss|pols|comm|edu|law|crim|urban)\b/.test(hay)) {
    return DECK_THEMES['seminar-warm']
  }
  if (/\b(case|strategy|pitch|startup|design|product|ux)\b/.test(hay)) {
    return DECK_THEMES['minimal-case']
  }
  const idx = stableHash(hay) % ALL_THEME_IDS.length
  return DECK_THEMES[ALL_THEME_IDS[idx]]
}
